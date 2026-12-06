"""Locate a pinned package on D: or the approved NAS; extract and verify the runtime on D:."""
import argparse
import testlab
testlab.start(__file__)
from materials import PINS, locate, obtain

parser=argparse.ArgumentParser()
parser.add_argument("version",choices=sorted(PINS))
parser.add_argument("--download",action="store_true",help="Allow a pinned official release download if local sources are missing")
parser.add_argument("--locate-only",action="store_true",help="Show the available source without extracting or downloading")
args=parser.parse_args()
if args.locate_only:
    found=locate(args.version)
    if not found:
        parser.exit(2,"No local or approved NAS package found.\n")
    print(found[0],flush=True)
else:
    print(obtain(args.version,args.download),flush=True)
