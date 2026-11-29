import {execFileSync} from 'node:child_process';
const repo=process.cwd();
const git=(a)=>execFileSync('git',a,{cwd:repo,encoding:'utf8'}).trim();
const f='test/js/control/LayerControl/ui/listPanel/railState.test.ts';
const merge='3ecfac1f0ef787bee04d58cf30f9195a98272477';
const parents=git(['rev-list','--parents','-n1',merge]).split(/\s+/).slice(1);
const base=git(['merge-base',parents[0],parents[1]]);
console.log('parents',parents,'base',base);
const patch=git(['diff','--unified=0','--no-color',base,parents[1],'--',f]);
const result=git(['show',merge+':'+f]);
const hunks=[];let cur=null;
for(const l of patch.split(/\r?\n/)){
 if(l.startsWith('@@ ')){cur={a:[],r:[]};hunks.push(cur);}
 else if(cur&&l.startsWith('+')&&!l.startsWith('+++'))cur.a.push(l.slice(1));
 else if(cur&&l.startsWith('-')&&!l.startsWith('---'))cur.r.push(l.slice(1));
}
const rl=result.split(/\r?\n/);let c=0;
for(const h of hunks){for(const n of h.a.map(x=>x.trim()).filter(Boolean)){
 while(c<rl.length&&!rl[c].includes(n))c++;
 if(c===rl.length){console.log('MISSING',JSON.stringify(n));process.exit(0);}
 c++;
}}
console.log('all added lines preserved in order');
