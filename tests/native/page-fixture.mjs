import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function buildFixture(directory, name) {
  const write = (file, data) =>
    writeFileSync(join(directory, file), typeof data === 'string' ? data : JSON.stringify(data));
  write('package.json', {
    name,
    version: '1.0.0',
    type: 'module',
    description: '样案检索',
    main: './index.js',
    exports: { '.': './index.js', './client': './client.js', './package.json': './package.json' },
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
  });
  write('cordis.patch.yml', [{ insert: [{ id: name + ':view', name }] }]);
  write('index.js', 'export const name="sample-view";export function apply(){}');
  write(
    'client.js',
    `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory:require=>{
    const React=require('react');
    return {apply(ctx){
      ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:'sample',label:()=> '样案检索'},()=>null));
      ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'sample',inject:()=>({})},()=>{
        const [count, set]=React.useState(() => Number(localStorage.getItem('count')||0));
        return React.createElement('button',{onClick:()=>{localStorage.setItem('count',String(count+1));set(count+1)}},'本地记录 '+count);
      }));
    }};
  }});`,
  );
}
