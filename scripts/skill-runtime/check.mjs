// Optional deployment check. Always use synthetic data and the production runner.
import {mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runSkillScript} from '../../dist/backend-ts/src/modules/skills/script-runner.js';

const dir=await mkdtemp(join(await realpath(tmpdir()),'ops-runtime-check-'));
const root=join(dir,'package'),logs=join(dir,'logs');
const probe='literal $HOME & *';
const programs={
 'check.py':`import os, sys
from pathlib import Path
assert os.getuid() != 0 and os.getcwd() == "/skill"
assert set(os.listdir("/sys/class/net")) == {"lo"}
assert Path("/logs/check.log").read_text() == "synthetic"
for path in ["/skill/new", "/logs/check.log", "/etc/new"]:
    try:
        Path(path).write_text("test")
    except OSError:
        continue
    raise RuntimeError("writable input")
Path("/tmp/temporary").write_text("check")
print(sys.argv[1])
`,
 'check.mjs':`import {existsSync} from "node:fs";
if (existsSync("/tmp/temporary")) process.exit(1);
console.log(process.argv[2]);
`,
 'check.sh':'printf "%s\\n" "$1"\n'
};
try{
 await mkdir(join(root,'scripts'),{recursive:true,mode:0o700});
 await mkdir(logs,{mode:0o700});
 await writeFile(join(logs,'check.log'),'synthetic',{mode:0o400});
 for(const [file,program] of Object.entries(programs)){
  const name='scripts/'+file;
  await writeFile(join(root,name),program,{mode:0o400});
  const result=await runSkillScript({root,logs,name,args:[probe]},AbortSignal.timeout(90000));
  if(!result.ok||result.output.trim()!==probe){
   console.error(file+' 未通过。'+(result.message||'请检查容器、挂载目录和运行账号权限。'));
   process.exitCode=1;
   break;
  }
  console.log(file+' 通过');
 }
}finally{await rm(dir,{recursive:true,force:true});}
