"""离线验证：python -m unittest discover -s scripts -p 'test_*.py'。所有浏览器请求都由本地夹具响应。"""
import io
import json
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote, urlsplit

from playwright.sync_api import Page, sync_playwright

if __package__:
    from . import collect_logs_probe_v3 as probe
else:
    import collect_logs_probe_v3 as probe

FILE = "log_20261228171501.123.zip"
FORM = """<!doctype html><meta charset="utf-8">
<div id="login"><input id="username"><input id="value" type="password">
<div class="loginformbutton" onclick="localStorage.session='yes';show();fetch('/login')">登录</div></div>
<div hidden id="panel">
<button id="run-log-tab">按运行日志采集</button><button id="log-type_radio_1">服务日志</button>
<div class="eui_paging"><button class="eui_selectCom">20</button></div>
<button id="product" class="eui_selectCom" onclick="optionsBox.hidden=false"></button>
<div id="optionsBox" hidden></div>
<div class="eui_doubleSelect">
<input id="searchBox" class="eui_searchInput" onkeydown="if(event.key==='Enter')stats(1,0)">
<span role="option" id="service"></span>
<button class="eui_doubleSelect_button_all2R" onclick="stats(1,1);fetch('/pick/'+selected)">&gt;&gt;</button>
<span id="counter"></span></div>
<input class="eui-datepicker-input" value="2026-12-28 17:15:00">
<input class="eui-datepicker-input" value="2026-12-28 17:15:00" onchange="if(drift)product.textContent='OTHER'">
<button onclick="submitTask()">开始采集</button>
</div>
<div class="eui-dialog" id="receipt" hidden>任务创建成功。任务编号: TASK
<button onclick="receipt.hidden=true;panel.hidden=true;historyTable.hidden=false">确定</button></div>
<table id="historyTable" hidden></table>
<script>
const names=NAMES,drift=DRIFT;
function show(){login.hidden=true;panel.hidden=false}
if(localStorage.session&&!EXPIRE)show();
function stats(total,n){counter.textContent='总计: '+total+'，已选: '+n}
let selected;
function choose(name){
 selected=name;product.textContent=name;optionsBox.hidden=true;searchBox.value='';stats(name==='empty'?0:5,0)
 service.textContent=name==='partial'?'example2-pod':'example-pod'
}
for(const name of names){
 const item=document.createElement('button');item.className='eui_popup_option';item.textContent=name;
 item.onclick=()=>choose(name);optionsBox.append(item)
}
document.onkeydown=e=>{if(e.key==='Escape')optionsBox.hidden=true};
product.hidden=!names.length;
// 故意忽略 URL 的产品参数。每个新页面都回到默认产品。
choose(names[0]||'legacy');
async function submitTask(){
 await fetch('/submit/'+selected,{method:'POST'});
 const header=names.length?'<th>产品名称</th>':'';
 function row(name){
  return '<tr><td>TASK</td>'+(names.length?'<td>'+name+'</td>':'')+
   '<td>example-pod</td><td>2026-12-28 12:00:00 至 2026-12-28 13:00:00</td>'+
   '<td>采集成功</td><td>2026-12-28 17:15:00</td><td>FILE</td>'+
   '<td><a href="/archive/'+name+'/FILE">下载</a></td></tr>'
 }
 historyTable.innerHTML='<tr><th>任务编号</th>'+header+'<th>采集范围</th><th>采集时间范围</th>'+
  '<th>状态</th><th>创建时间</th><th>文件名</th><th>操作</th></tr>'+
  (names.length?row('OTHER'):'')+row(selected);
 receipt.hidden=false
}
</script>""".replace("FILE", FILE)


class ProductProbe(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        runtime = sync_playwright().start()
        cls.addClassCleanup(runtime.stop)
        binary = next((path for path in [runtime.chromium.executable_path, "/usr/bin/chromium"] if Path(path).is_file()), None)
        if not binary:
            raise unittest.SkipTest("需要 Playwright Chromium 或 /usr/bin/chromium")
        cls.browser = runtime.chromium.launch(executable_path=binary)
        cls.addClassCleanup(cls.browser.close)

    def simulate(self, names, *options, failure=False, drift=False, expire=False):
        context = self.browser.new_context(service_workers="block")
        self.addCleanup(context.close)
        events = []
        html = FORM.replace("NAMES", json.dumps(names)).replace("DRIFT", json.dumps(drift)).replace("EXPIRE", json.dumps(expire))

        def route(intercept):
            path = unquote(urlsplit(intercept.request.url).path)
            if path == "/adminhomeui/index.html":
                return intercept.fulfill(content_type="text/html", body=html)
            events.append(path)
            if path.startswith("/archive/"):
                data = io.BytesIO()
                with zipfile.ZipFile(data, "w") as archive:
                    archive.writestr("test.log", path.split("/")[2])
                return intercept.fulfill(content_type="application/zip", body=data.getvalue(),
                                         headers={"Content-Disposition": "attachment; filename=" + FILE})
            intercept.fulfill(body="ok")

        context.route("**/*", route)
        output = Path(__file__).resolve().parents[1] / ".tmp"
        output.mkdir(exist_ok=True)
        root = tempfile.TemporaryDirectory(dir=output)
        self.addCleanup(root.cleanup)
        argv = ["probe", "--url", "https://osmu.invalid", "--user", "synthetic", "--password", "secret", "--pod", "example",
                "--start", "2026-12-28 12:00:00", "--end", "2026-12-28 13:00:00", "--output", root.name, "--timeout", "15", *options]
        def run(args, password):
            probe.collect_products(context, args, password)

        wait = Page.wait_for_timeout
        with patch.object(probe, "run", run), patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()), \
                patch.object(Page, "wait_for_timeout", lambda self, ms: wait(self, min(ms, 15))):
            result = probe.main()
        folder, = Path(root.name).iterdir()
        self.assertRegex(folder.name, r"^probe_\d{8}_\d{6}_\d{6}$")
        diagnostic = (folder / "diagnostic.txt").read_text(encoding="utf-8-sig")
        self.assertNotRegex(diagnostic, r"secret|synthetic|MAE-|example|osmu\.invalid")
        self.assertEqual(result, int(failure), diagnostic)
        self.assertEqual(events.count("/login"), 1)
        files = {}
        for path in folder.rglob("*.zip"):
            with zipfile.ZipFile(path) as archive:
                files[path.relative_to(folder).as_posix()] = archive.read("test.log").decode()
        return events, files

    def test_multi_product_saves_every_hit_once(self):
        for names in (["MAE-1", "MAE-2"], ["MAE-1", "MAE-2", "MAE-3"]):
            events, files = self.simulate(names)
            self.assertEqual([p for p in events if p.startswith("/submit/")], ["/submit/"+n for n in names])
            self.assertEqual(files, {name+"/"+FILE: name for name in names})

    def test_only_hit_or_specified_product_stays_in_run_directory(self):
        self.assertEqual(self.simulate([])[1], {FILE: "legacy"})
        self.assertEqual(self.simulate(["empty", "MAE-2", "partial"])[1], {FILE: "MAE-2"})
        self.assertEqual(self.simulate(["MAE-1", "MAE-2"], "--product", "MAE-2")[1], {FILE: "MAE-2"})

    def test_check_only_verifies_every_hit_without_submitting(self):
        events, files = self.simulate(["MAE-1", "MAE-2"], "--check-only")
        self.assertEqual(events, ["/login", "/pick/MAE-1", "/pick/MAE-2"])
        self.assertFalse(files)

    def test_mismatch_duplicate_unsafe_or_changed_products_block_submit(self):
        for names, options, drift in [(["MAE-1"], ["--product", "mae-1"], False), (["MAE-1", "mae-1"], [], False),
                                      (["MAE-1", "../unsafe"], [], False), (["MAE-1"], [], True)]:
            events, files = self.simulate(names, *options, drift=drift, failure=True)
            self.assertFalse(any(event.startswith("/submit/") for event in events))
            self.assertFalse(files)

    def test_session_loss_preserves_first_archive_without_second_login(self):
        _, files = self.simulate(["MAE-1", "MAE-2"], failure=True, expire=True)
        self.assertEqual(files, {"MAE-1/"+FILE: "MAE-1"})


if __name__ == "__main__":
    unittest.main()
