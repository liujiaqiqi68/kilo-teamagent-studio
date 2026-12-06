'use strict'
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const {spawn} = require('node:child_process')
const [source, project, out, kilo, port] = process.argv.slice(2)
const lab = require("../testlab.cjs")
lab.owned(project); lab.owned(out); lab.source(source); lab.source(kilo)
const host = require(path.join(source, 'extension', 'host.cjs'))
async function run() {
  const feed = await host.openFeed(project, {
    onState(s) { fs.appendFileSync(path.join(out, 'feed.ndjson'), JSON.stringify({at:Date.now(), state:s})+'\n') },
    onWaiting(reason) { fs.appendFileSync(path.join(out, 'feed.ndjson'), JSON.stringify({at:Date.now(), reason})+'\n') }
  })
  const log = fs.openSync(path.join(out, 'runtime.log'), 'w')
  const runtime = spawn(kilo, ['serve','--hostname','127.0.0.1','--port',port], {cwd:project,env:process.env,windowsHide:true,stdio:['ignore',log,log]})
  fs.closeSync(log)
  fs.writeFileSync(path.join(out, 'process.json'), JSON.stringify({pid:runtime.pid,owner:process.pid}))
  let previous = '';
  const timer = setInterval(async () => {
    if (fs.existsSync(path.join(out, 'stop'))) {
      clearInterval(timer)
      if (runtime.exitCode === null) runtime.kill()
      await feed.close()
      return
    }
    const wanted = await fsp.readFile(path.join(out, 'pin.json'),'utf8').catch(() => '')
    if (wanted && wanted !== previous) { feed.select(JSON.parse(wanted)); previous=wanted }
  },100)
}
run().catch(e=>{console.error(e); process.exitCode=1})
