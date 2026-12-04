"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const host = require("../extension/host.cjs");
const team = require("../extension/team.cjs");

const extension = path.resolve(__dirname, "../extension");
const bridge = path.join(extension, "bridge.js");
const configNames = ["kilo.jsonc", "kilo.json", "opencode.jsonc", "opencode.json"];
const configPaths = [...configNames, ...configNames.map(n => ".kilo/" + n)];
const modules = ["view-v3.js", "personal.cjs", "effort.cjs"];
const rootSpecs = modules.map(n => "./.kilo/teamagent-studio/" + n);
const nestedSpecs = modules.map(n => "./teamagent-studio/" + n);
const forwarders = modules.map(n => "teamagent-studio-" + path.parse(n).name + ".js");
const pluginIds = ["teamagent-studio-session-view-v3", "teamagent-personal-models", "teamagent-personal-effort"];
const runNode = promisify(execFile);
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const prepare = project => host.prepareBridge(project, bridge);
const config = (project, name) => fs.readFile(path.join(project, name), "utf8").then(host.parseConfig);
const missing = file => fs.lstat(file).then(() => false, e => {
  if (e.code === "ENOENT") return true;
  throw e;
});

async function snapshot(root, prefix = "") {
  const result = {};
  for (const entry of await fs.readdir(path.join(root, prefix), { withFileTypes: true })) {
    const key = prefix + entry.name;
    const file = path.join(root, key);
    if (entry.isSymbolicLink()) result[key] = "link:" + await fs.readlink(file);
    else if (entry.isDirectory()) Object.assign(result, await snapshot(root, key + "/"));
    else result[key] = digest(await fs.readFile(file));
  }
  return result;
}

function preserved(before, after) {
  for (const [name, hash] of Object.entries(before)) assert.equal(after[name], hash, name);
  return Object.keys(after).filter(k => !Object.hasOwn(before, k)).sort();
}

async function scaffold(box, name) {
  const project = path.join(box, name);
  await fs.mkdir(project);
  assert.equal(await team.createTeam(project, path.join(extension, "starter"),
    "teamagent-profile/main", "teamagent-profile/visual"), "added");
  return project;
}

async function occupy(project, names) {
  for (const name of names) {
    await fs.writeFile(path.join(project, name), JSON.stringify({ $schema: "https://app.kilo.ai/config.json", instructions: [] }) + "\n");
  }
}

async function stableReopen(project) {
  const before = await snapshot(project);
  assert.equal(await prepare(project), "installed");
  assert.deepEqual(await snapshot(project), before);
}

async function nativeImports(project, indices) {
  for (const i of indices) {
    const url = pathToFileURL(path.join(project, ".kilo/plugins", forwarders[i]));
    const mod = (await import(url.href)).default;
    assert.equal(mod.id, pluginIds[i]);
    assert.equal(typeof mod.server, "function");
  }
}

async function parallelInstall(project) {
  const before = await snapshot(project);
  const script = "require(process.argv[1]).prepareBridge(process.argv[2],process.argv[3]).then(console.log).catch(e=>{console.error(e);process.exitCode=1})";
  const runs = await Promise.all(Array.from({ length: 8 }, () =>
    runNode(process.execPath, ["-e", script, path.join(extension, "host.cjs"), project, bridge])));
  const states = runs.map(r => r.stdout.trim());
  assert(states.includes("added"));
  assert(states.every(s => s === "added" || s === "installed"), states.join(","));
  const added = preserved(before, await snapshot(project));
  assert(!added.some(n => n.endsWith(".tmp")));
  await stableReopen(project);
  return { processes: runs.length, added_files: added, reopen: "installed" };
}

async function historicalPackages(box, dirs) {
  if (!dirs.length) return { tested:false, reason:"Pass an extracted previous release's extension directory for cross-version checks." };
  const project=await scaffold(box,"示例升级项目");
  const versions=[],packages=[];
  for(const supplied of dirs){
    const dir=path.resolve(supplied);
    const previous=JSON.parse(await fs.readFile(path.join(dir,"package.json"),"utf8"));
    assert.equal(previous.publisher,"teamagent-local");
    assert.equal(previous.name,"teamagent-studio");
    assert(!versions.includes(previous.version),"Provide distinct prior versions");
    versions.push(previous.version);
    const old = require(path.join(dir, "host.cjs"));
    const install = () => old.prepareBridge(project, path.join(dir, "bridge.js"));
    assert.equal(await install(), "added");
    packages.push(install);
    for (const n of ["personal.cjs", "effort.cjs"]) {
      assert.deepEqual(await fs.readFile(path.join(dir, n)), await fs.readFile(path.join(extension, n)));
    }
  }
  const before = await snapshot(project);
  const nextConfig=configNames.find(name=>!Object.hasOwn(before,name));
  assert(nextConfig,"Expected an available root registration in the synthetic project");
  const mixed=await Promise.all([...packages.map(open=>open()),prepare(project),prepare(project)]);
  assert(mixed.slice(0,packages.length).every(status=>status==="installed"));
  assert(mixed.slice(packages.length).every(status=>["added","installed"].includes(status)));
  const added=preserved(before,await snapshot(project));
  if(Object.hasOwn(before,".kilo/teamagent-studio/view-v3.js")){
    assert.deepEqual(added,[]);
  }else{
    assert.deepEqual(added,[".kilo/teamagent-studio/view-v3.js",nextConfig].sort());
    assert.deepEqual((await config(project,nextConfig)).plugin,[rootSpecs[0]]);
  }
  assert((await Promise.all(packages.map(open=>open()))).every(status=>status==="installed"));
  await stableReopen(project);
  return { tested: true, versions, added_files: added, old_and_new_reopen: "installed", original_project_files: Object.keys(before).length };
}

async function run() {
  const box = await fs.mkdtemp(path.join(os.tmpdir(), "teamagent-installer-v3-"));
  process.env.LOCALAPPDATA = path.join(box, "private");
  const report = {};
  const normal = await scaffold(box, "正常 中文项目");
  assert.equal(await prepare(normal), "added");
  assert.deepEqual((await config(normal, "kilo.jsonc")).plugin, rootSpecs);
  await stableReopen(normal);
  report.fresh = { registration: "kilo.jsonc", specs: rootSpecs, reopen: "installed" };

  const four = await scaffold(box, "四配置");
  await occupy(four, configNames);
  const beforeFour = await snapshot(four);
  assert.equal(await prepare(four), "added");
  assert.deepEqual((await config(four, ".kilo/kilo.jsonc")).plugin, nestedSpecs);
  const fourAdded = preserved(beforeFour, await snapshot(four));
  assert.deepEqual(fourAdded, [".kilo/kilo.jsonc", ...modules.map(n => ".kilo/teamagent-studio/" + n)].sort());
  await stableReopen(four);
  report.four_root_configs = { added_files: fourAdded, reopen: "installed" };
  report.remaining_nested_config_slots = [];
  for (let slot = 5; slot < configPaths.length; slot++) {
    const project = await scaffold(box, "nested-" + slot);
    await occupy(project, configPaths.slice(0, slot));
    const before = await snapshot(project);
    assert.equal(await prepare(project), "added");
    assert.deepEqual((await config(project, configPaths[slot])).plugin, nestedSpecs);
    preserved(before, await snapshot(project));
    await stableReopen(project);
    report.remaining_nested_config_slots.push(configPaths[slot]);
  }

  const all = await scaffold(box, "八配置");
  await occupy(all, configPaths);
  report.eight_configs = await parallelInstall(all);
  assert.deepEqual(report.eight_configs.added_files, [
    ...modules.map(n => ".kilo/teamagent-studio/" + n), ...forwarders.map(n => ".kilo/plugins/" + n)
  ].sort());
  await nativeImports(all, [0, 1, 2]);
  report.eight_configs.imported_plugin_ids = pluginIds;
  // Simulate the project owner freeing a former config slot, then reopening.
  await fs.unlink(path.join(all, "kilo.jsonc"));
  await stableReopen(all);
  assert(await missing(path.join(all, "kilo.jsonc")));
  report.eight_configs.reopen_with_free_root_uses_existing_forwarders = true;

  const partial = await scaffold(box, "部分已登记");
  await occupy(partial, configPaths);
  const manual = "\uFEFF{\r\n // keep custom settings\r\n \"plugin\": [[" +
    JSON.stringify(rootSpecs[1]) + ",{}],],\r\n}\r\n";
  await fs.writeFile(path.join(partial, "opencode.jsonc"), manual);
  await fs.writeFile(path.join(partial, ".kilo/kilo.json"), JSON.stringify({ plugin: [nestedSpecs[2]] }));
  const beforePartial = await snapshot(partial);
  assert.equal(await prepare(partial), "added");
  assert.deepEqual(await fs.readdir(path.join(partial, ".kilo/plugins")), [forwarders[0]]);
  await nativeImports(partial, [0]);
  const partialAdded = preserved(beforePartial, await snapshot(partial));
  await stableReopen(partial);
  report.merged_root_and_nested_config = { added_files: partialAdded, existing_registrations_preserved: true };
  report.individually_missing = [forwarders[0]];
  for (const index of [1, 2]) {
    const project = await scaffold(box, "only-" + modules[index]);
    await occupy(project, configPaths);
    const plugin = nestedSpecs.filter((_, i) => i !== index);
    await fs.writeFile(path.join(project, ".kilo/opencode.jsonc"), JSON.stringify({ plugin }));
    assert.equal(await prepare(project), "added");
    assert.deepEqual(await fs.readdir(path.join(project, ".kilo/plugins")), [forwarders[index]]);
    await nativeImports(project, [index]);
    await stableReopen(project);
    report.individually_missing.push(forwarders[index]);
  }

  const race = await scaffold(box, "多个新窗口");
  report.free_config_race = await parallelInstall(race);
  assert.deepEqual(report.free_config_race.added_files,
    ["kilo.jsonc", ...modules.map(n => ".kilo/teamagent-studio/" + n)].sort());
  assert.deepEqual((await config(race, "kilo.jsonc")).plugin, rootSpecs);

  const collision = await scaffold(box, "自定义同名转发");
  await occupy(collision, configPaths);
  await fs.mkdir(path.join(collision, ".kilo/plugins"));
  const reserved = path.join(collision, ".kilo/plugins", forwarders[1]);
  await fs.writeFile(reserved, "export default {id:'custom'};\n");
  const original = await snapshot(collision);
  assert.equal(await prepare(collision), "conflict");
  assert.equal(await prepare(collision), "conflict");
  assert.deepEqual(await snapshot(collision), original);
  report.custom_forwarder = { result: "conflict", repeated: true, existing_hashes_preserved: true, partial_files: 0 };
  await fs.rename(reserved, path.join(collision, ".kilo/plugins/user-owned.js"));
  assert.equal(await prepare(collision), "added");
  await stableReopen(collision);
  report.custom_forwarder.reopen_after_user_resolves_collision = "installed";

  const custom = path.join(normal, ".kilo/teamagent-studio/view-v3.js");
  const managed = await fs.readFile(custom, "utf8");
  await fs.writeFile(custom, "\uFEFF" + managed.replace(/\r?\n/g, "\r\n"));
  await stableReopen(normal);
  report.line_endings = { BOM_and_CRLF_preserved: true };
  await fs.appendFile(custom, "\n// Project maintainer override\n");
  const modified = await snapshot(normal);
  assert.equal(await prepare(normal), "conflict");
  assert.deepEqual(await snapshot(normal), modified);
  report.custom_observer = { result: "conflict", existing_hashes_preserved: true };

  const links = await scaffold(box, "链接保护");
  await occupy(links, configPaths);
  const outside = path.join(box, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "owner.txt"), "belongs to the project owner");
  const outsideBefore = await snapshot(outside);
  const linkKind = process.platform === "win32" ? "junction" : "dir";
  await fs.symlink(outside, path.join(links, ".kilo/plugins"), linkKind);
  const linksBefore = await snapshot(links);
  assert.equal(await prepare(links), "conflict");
  assert.deepEqual(await snapshot(links), linksBefore);
  assert.deepEqual(await snapshot(outside), outsideBefore);
  report.symbolic_plugin_directory = { result: "conflict", external_target_unchanged: true };
  const fileLinks = await scaffold(box, "文件链接保护");
  const moduleDirectory = path.join(fileLinks, ".kilo/teamagent-studio");
  const outsideObserver = path.join(outside, "user-observer.js");
  await fs.mkdir(moduleDirectory);
  await fs.copyFile(bridge, outsideObserver);
  try { await fs.symlink(outsideObserver, path.join(moduleDirectory, modules[0]), "file"); }
  catch (e) {
    if (process.platform !== "win32" || !["EPERM", "EACCES"].includes(e.code)) throw e;
    report.symbolic_observer_file = { skipped: true, reason: "Windows denied creation of a file symlink" };
  }
  if (!report.symbolic_observer_file) {
    const beforeLinks = await snapshot(fileLinks), outsideFiles = await snapshot(outside);
    assert.equal(await prepare(fileLinks), "conflict");
    assert.deepEqual(await snapshot(fileLinks), beforeLinks);
    assert.deepEqual(await snapshot(outside), outsideFiles);
    report.symbolic_observer_file = { result: "conflict", external_target_unchanged: true };
  }

  report.released_packages = await historicalPackages(box, process.argv.slice(2));
  report.status = "PASS";
  const destination = process.env.TEAMAGENT_INSTALLER_EVIDENCE || path.join(__dirname, "../evidence/installer-upgrade.json");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, JSON.stringify(report, null, 2) + "\n");
  console.log("Installer upgrade PASS", destination);
}

run().catch(e => { console.error(e); process.exitCode = 1; });
