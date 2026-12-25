export function version(b:string,c:string,active='',today=new Date()){
 const raw=b.trim()||c.trim(),source=b.trim()?'sProdBNoName':raw?'sProdCNoName':'';
 const m=/^([a-z][\w-]*?)\s*(V\d{3})(R\d{3})(C\d{2,3})(SPC\d+)?(B\d{2,3})?$/i.exec(raw.toUpperCase());
 if(!m)return {raw,source,code:'',branch:'',stage:raw?'格式待确认':'版本缺失',inDev:null};
 const [,product,v='',r='',line='',spc='',build='']=m;
 const n=Number(r.slice(1)),year=2000+n,isB=Number(line.slice(1))>=10,code=n+(isB?'B':'A');
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).format(today);
 const inDev=active?code===active:isB?date>=year-1+'-07'&&date<=year+'-06':date>=year-1+'-01'&&date<=year-1+'-06';
 const stages:Record<string,string>={SPC010:'TR5 Beta',SPC100:'TR6 Beta',SPC150:'GA 后中国区',SPC160:'GA 后海外',SPC210:'GA 后全球收编'};
 const stage=/^B0[1-4][1-9]$/.test(build)?'TR4A 第'+build[2]+'迭代第'+build[3]+'次转测':
  [spc?stages[spc]||'里程碑待确认':'',build?'维护构建 '+build:''].filter(Boolean).join(' · ')||'C 版本';
 return {raw,source,code,product,v,r,line,spc,build,stage,year,inDev,basis:active?'指定在研版本':'按日期推断',branch:inDev?'master':'br_MAE'+v+r+line+'_release'};
}

// Local shorthand follows MAE branch conventions. DTS product fields stay strict.
export function localVersion(raw:string,active='',at=new Date()){
 raw=raw.trim();
 const short=/^([1-9]\d{0,2})([AB])$/i.exec(raw);
 if(!short)return {...version(raw,'',active,at),source:raw?'本地填写':''};
 const release='MAE V100R'+short[1]!.padStart(3,'0')+(raw.toUpperCase().endsWith('B')?'C10':'C00');
 return {...version(release,'',active,at),raw:raw.toUpperCase(),source:'本地填写',stage:'版本代号'};
}
