"""Offline provenance checks for reproducible candidate/stable references."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]

def main():
    parser=argparse.ArgumentParser(description='Check release provenance without publishing')
    parser.add_argument('--tag',required=True)
    parser.add_argument('--commit',required=True)
    parser.add_argument('--package',type=Path,required=True)
    parser.add_argument('--ci-url',required=True)
    parser.add_argument('--status',choices=['candidate','installed','stable'],default='candidate')
    parser.add_argument('--record',type=Path,default=ROOT/'release-metadata.json')
    args=parser.parse_args()
    if not re.fullmatch(r'v\d+\.\d+\.\d+(?:-rc\.\d+)?',args.tag): raise SystemExit('invalid tag')
    if not re.fullmatch(r'[0-9a-f]{40}',args.commit): raise SystemExit('invalid commit')
    if not re.match(r'https://github.com/.+/actions/runs/\d+$',args.ci_url): raise SystemExit('invalid CI URL')
    manifest=json.loads((ROOT/'plugin/ghost.json').read_text(encoding='utf-8'))
    version=manifest['version']
    if not args.tag.startswith('v'+version): raise SystemExit('tag and manifest mismatch')
    tag_ref=subprocess.run(['git','rev-parse','--verify','refs/tags/'+args.tag],cwd=ROOT,text=True,capture_output=True)
    if tag_ref.returncode==0 and tag_ref.stdout.strip()!=args.commit:
        raise SystemExit('tag commit mismatch or moved tag')
    if args.status=='stable' and tag_ref.returncode!=0:
        raise SystemExit('stable status requires an existing tag')
    package=args.package.resolve()
    if not package.is_file(): raise SystemExit('package missing')
    digest=hashlib.sha256(package.read_bytes()).hexdigest()
    record=args.record
    if record.exists():
        prior=json.loads(record.read_text(encoding='utf-8'))
        if prior.get('tag')==args.tag and prior.get('commit')!=args.commit: raise SystemExit('tag moved')
    record.write_text(json.dumps({'tag':args.tag,'commit':args.commit,'version':version,'packageSha256':digest,'ciUrl':args.ci_url,'status':args.status},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(f'PASS metadata {args.tag} {args.commit} SHA256={digest} status={args.status}')

if __name__=='__main__': main()
