"""Run in the existing D-only test lab. Pass --write to regenerate the three product PNGs."""
import argparse
import json
import sys
from pathlib import Path

import testlab

testlab.start(__file__)
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from bake_pet_motion import render

parser = argparse.ArgumentParser()
parser.add_argument("--write", action="store_true")
args = parser.parse_args()
print(json.dumps(render(testlab.scratch("pet-shader-"), write=args.write), indent=2))
