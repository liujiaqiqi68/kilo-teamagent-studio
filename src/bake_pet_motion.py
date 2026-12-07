"""Bake TeamAgent's transparent comic assets and motion curves with desktop OpenGL."""
from hashlib import sha256
from pathlib import Path
import os
import shutil
import subprocess

from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
VIEWER = Path(os.environ.get("TEAMAGENT_GLSL_VIEWER") or shutil.which("glslViewer") or "glslViewer")
SHADER = ASSETS / "pet-motion.frag"
REGIONS = {
    "pet-fx.png": (0, 0, 384, 288),
    "pet-balloon.png": (0, 288, 488, 446),
    "pet-motion.png": (0, 446, 128, 452),
}


def unpack(frame):
    if frame.size != (976, 452):
        raise ValueError("Unexpected shader capture size")
    pigment = frame.crop((0, 0, 488, 452)).convert("RGB")
    coverage = frame.crop((488, 0, 976, 452)).getchannel("R")
    pigment.putalpha(coverage)
    return {name: pigment.crop(box) for name, box in REGIONS.items()}


def verify(images):
    motion = images["pet-motion.png"]
    if motion.getchannel("A").getextrema() != (255, 255):
        raise ValueError("Motion lookup lost alpha")
    for row in range(6):
        for x in (0, 127):
            if motion.getpixel((x, row))[:3] != (128, 128, 128):
                raise ValueError("Motion path must return exactly to its anchor")
    jump = [(motion.getpixel((x, 3))[1] - 128) / 127 * 42 for x in range(128)]
    if not (-41 <= min(jump) <= -36 and 45 <= jump.index(min(jump)) <= 65):
        raise ValueError("Jump height or phase is outside its specified range")
    if len({motion.crop((0,y,128,y+1)).tobytes() for y in range(6)}) != 6:
        raise ValueError("Motion rows must be distinct")
    fx = images["pet-fx.png"].getchannel("A")
    for row in range(3):
        tiles = [fx.crop((x*96, row*96, (x+1)*96, (row+1)*96)) for x in range(4)]
        if len({tile.tobytes() for tile in tiles}) != 4:
            raise ValueError("Animation poses must differ")
        for tile in tiles:
            box = tile.getbbox()
            if not box or min(box[:2]) < 1 or max(box[2:]) >= 96:
                raise ValueError("An action leaks into the adjacent frame")
            if sum(tile.histogram()[1:255]) < 50:
                raise ValueError("An action lost its soft outline")
    balloon = images["pet-balloon.png"]
    if balloon.getpixel((0, 0))[3] or balloon.getpixel((200, 70))[3] != 255:
        raise ValueError("Speech balloon coverage is inverted or clipped")
    return {"jump_min_dip": round(min(jump), 2), "jump_peak_column": jump.index(min(jump)),
            "motion_rows": 6, "action_frames": 12,
            "balloon_partial_alpha_pixels": sum(balloon.getchannel("A").histogram()[1:255])}


def render(scratch, *, write):
    # The caller supplies the D-drive supervisor's empty directory; rendering
    # the fixed sheet once avoids relying on frame clocks or audio devices.
    if any(scratch.iterdir()):
        raise ValueError("Render destination must be empty")
    shader = scratch / "motion.frag"
    shutil.copyfile(SHADER, shader)
    args = [str(VIEWER), "--headless", "--noncurses", "-w", "976", "-h", "452",
            shader.name, "-E", "sequence,0,0.4,10"]
    result = subprocess.run(args, cwd=scratch, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            timeout=40, creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode or any(msg in result.stdout.lower() for msg in
            (b"found error while compiling", b"linking failed", b"error compiling", b"failed to link")):
        raise RuntimeError("GLSL host reported a rendering failure")
    frames = sorted(scratch.glob("*.png"))
    if len(frames) < 2:
        raise RuntimeError("GLSL host did not return its settled frame")
    with Image.open(frames[-1]) as frame:
        images = unpack(frame)
    receipt = verify(images)
    receipt["shader_sha256"] = sha256(SHADER.read_bytes()).hexdigest()
    receipt["outputs"] = {}
    for name, img in images.items():
        generated, target = scratch / name, ASSETS / name
        img.save(generated, optimize=True)
        digest = sha256(generated.read_bytes()).hexdigest()
        if write:
            os.replace(generated, target)
        elif not target.is_file() or sha256(target.read_bytes()).hexdigest() != digest:
            raise ValueError("GLSL rebuild differs from the packaged asset: " + name)
        receipt["outputs"][name] = {"size": list(img.size), "sha256": digest, "bytes": target.stat().st_size}
    return receipt
