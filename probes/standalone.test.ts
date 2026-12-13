import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
test('production executable works outside the source tree',()=>{const bin=resolve('dist',process.platform==='win32'?'lanes.exe':'lanes');const dir=mkdtempSync(join(tmpdir(),'lanes-binary-'));try{const path=process.platform==='win32'?dirname(spawnSync('where',['git'],{encoding:'utf8'}).stdout.trim().split(/\r?\n/)[0]!):'/usr/bin:/bin';const r=spawnSync(bin,['--json','--version'],{cwd:dir,encoding:'utf8',env:{...process.env,PATH:path}});expect(r.status).toBe(0);expect(JSON.parse(r.stdout)).toEqual({ok:true,result:{version:'0.0.0'}});}finally{rmSync(dir,{recursive:true,force:true});}});
