#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立的 OSMU 采集验证脚本。使用 Python Playwright，与平台运行时分开。

仅对已获客户书面授权的产品、服务与时段运行。每个命中的产品最多创建一次真实任务，
在可识别的下载提示中自动确认。默认兼容自签名证书，仅在可信管理网使用。
运行时加 --help 查看参数。不会修改 Ops Studio。
"""
import argparse
import getpass
import math
import os
import re
import shutil
import sys
import time
import unicodedata
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from email.message import Message
from email.utils import parsedate_to_datetime
from importlib.metadata import version
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

try:
    from playwright.sync_api import sync_playwright, Error as BrowserError, TimeoutError as BrowserTimeout
except ImportError:
    sys.exit("请先安装 Python Playwright（python -m pip install playwright）。")

FMT = "%Y-%m-%d %H:%M:%S"
DT = r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d"
PICKERS = "input.eui-datepicker-input:visible"
ICONS = ".eui-datepicker-icon-calendar:visible"
PANEL = ".eui-date-picker-panel:visible"
DIALOG = ".eui-message-dialog-pro:visible,.eui-dialog:visible,[role=dialog]:visible,[class*='message-dialog']:visible,[class*='modal']:visible"
PRIMARY = ".eui-message-dialog-pro-button-area button.eui-btn-primary:visible"
# 分页也使用 eui_selectCom，不能把页大小当作产品。
PRODUCT = ".eui_selectCom:visible:not(.eui_paging .eui_selectCom)"
OPTION = ".eui_popup_option:visible"
HISTORY = r"历史任务列表|历史任务|Historical Tasks|Histor(?:ical|y) Task List"
PERMISSION = re.compile(r"授权|书面|同意|许可|下载|authori[sz]|consent|permission|approval|download|agree", re.I)
DATA_PAGE = "/adminhomeui/index.html#/data-collection"
STAGE = "初始化"
REPORT = None


class Stop(Exception):
    """仅包含可分享的固定提示，不传入页面正文、输入参数或原始异常。"""


def note(text):
    line = time.strftime("[%H:%M:%S] ") + text
    print(line, flush=True)
    if REPORT:
        print(line, file=REPORT, flush=True)


def stage(label):
    global STAGE
    STAGE = label
    note(label)


def origin(url):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.password is not None:
        raise Stop("请使用不含账号密码的 HTTPS 管理面地址。")
    return parsed.hostname.lower(), 443 if parsed.port is None else parsed.port


def same_origin(url, site):
    try:
        return origin(url) == site
    except (Stop, ValueError):
        return False


def exact(words):
    return re.compile(r"^\s*(?:" + words + r")\s*$", re.I)


def whole(keyword):
    return re.compile(r"(?:^|[^a-z0-9_.])" + re.escape(keyword) + r"(?=$|[^a-z0-9_.])", re.I)


def button(where, words):
    return where.locator("button:visible").filter(has_text=exact(words))


def norm(s):
    return re.sub(r"(\d{4})[-./年](\d{2})[-./月](\d{2})日?[T\s]+", r"\1-\2-\3 ", " ".join(s.split()))


def wall(s):
    """将平台显示时间放在一条无时区的秒刻度上，不转换用户请求的起止时间。"""
    s = norm(s)
    if not re.fullmatch(DT, s):
        return None
    try:
        return int(datetime.strptime(s, FMT).replace(tzinfo=timezone.utc).timestamp())
    except ValueError:
        return None


def local_offset(t):
    return int(datetime.fromtimestamp(t).astimezone().utcoffset().total_seconds())


def fields(page):
    # 只读日历控件的 value 可能一直是初始化值，确认后的值在 title。
    values = page.locator(PICKERS).evaluate_all("els => els.map(e => [e.title,e.defaultValue,e.value])")
    return [[norm(v) for v in row] for row in values]


def committed(page):
    panel = page.locator(ICONS).count() > 0
    return [title if panel or title else value for title, _, value in fields(page)]


def close_reminder(page):
    dialogs = page.locator(DIALOG + ",[class*='dialog']:visible,[class*='drawer']:visible").filter(
        has_text=re.compile(r"稍后提醒|Remind me after", re.I),
        has_not_text=PERMISSION)
    ok = button(dialogs, "OK|确定")
    if ok.count() == 1:
        ok.click()
        note("已关闭提醒弹窗。")
        page.wait_for_timeout(1000)
    # 有告警时，固定在右下角的异常通知浮窗会盖住页面底部的下载链接，点确定只是收起提示。
    notice = page.locator("[class*='exception-notice']:not([class*='exception-notice'] *):visible").filter(
        has_text=re.compile(r"异常通知|exception", re.I), has_not_text=PERMISSION,
        has_not=page.locator("input,select,textarea,[role=checkbox],.eui_checkbox,"
                             ".ah-download-confirm-dialog-checkbox,.warn-information-download-dialog-check-box"))
    if notice.count() != 1:
        return
    ok = button(notice, "OK|确定")
    if ok.count() == 1 and ok.is_enabled():
        ok.click()
        note("已关闭异常通知浮窗。")
        page.wait_for_timeout(1000)


def form_url(args):
    return args.url + DATA_PAGE + ("?product=" + quote(args.product, safe="") if args.product else "")


def valid_product(name):
    # 产品名既用于页面精确匹配，也可能成为 Windows 上的目录名，不能替换字符后合并两个产品。
    return (bool(re.fullmatch(r"[A-Za-z0-9\u3400-\u9fff_-][A-Za-z0-9\u3400-\u9fff_.-]{0,63}", name))
            and not name.endswith(".")
            and not re.match(r"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|diagnostic\.txt)(?:\.|$)", name, re.I))


def current_product(page):
    select = page.locator(PRODUCT)
    count = select.count()
    if not count:
        return None  # 旧版单产品表单没有下拉框
    if count != 1:
        raise Stop("产品下拉框不唯一，未提交。")
    name = select.inner_text().strip()
    if not valid_product(name):
        raise Stop("当前产品名无法确认，未提交。")
    return name


def verify_product(page, name):
    if current_product(page) != name:
        raise Stop("页面实际产品与目标不一致，未提交。")


def product_names(page):
    """只读展开，兼容选项中包含或省略当前项。名称按原样匹配，禁止大小写重名。"""
    current = current_product(page)
    if current is None:
        return [None]
    options = page.locator(OPTION)
    if options.count():
        raise Stop("存在其它已展开的下拉框，无法确认产品。")
    if not page.locator(PRODUCT).is_enabled():
        return [current]
    page.locator(PRODUCT).click()
    try:
        options.first.wait_for(timeout=5000)
        page.wait_for_timeout(500)
        names = [value.strip() for value in options.all_inner_texts()]
    finally:
        page.keyboard.press("Escape")
    options.first.wait_for(state="hidden")
    verify_product(page, current)
    if current not in names and names:
        names.insert(0, current)
    if (not names or len(names) > 64 or not all(map(valid_product, names))
            or len(set(name.casefold() for name in names)) != len(names)):
        raise Stop("产品名称不安全、重名或数量异常，未提交。")
    return [current] + [name for name in names if name != current]


def choose_product(page, name):
    # URL 参数大小写不符时，平台可能静默回到默认产品。必须以页面显示为准。
    if current_product(page) == name:
        return
    if not name or page.locator(PRODUCT).count() != 1 or page.locator(OPTION).count():
        raise Stop("无法核对目标产品，未提交。")
    page.locator(PRODUCT).click()
    option = page.locator(OPTION).filter(has_text=re.compile(r"^\s*" + re.escape(name) + r"\s*$"))
    option.first.wait_for(timeout=5000)
    if option.count() != 1 or not option.is_enabled():
        raise Stop("目标产品不唯一或不可选，未提交。")
    option.click()
    page.wait_for_timeout(3000)
    if page.locator(OPTION).count():
        raise Stop("产品选项仍在显示，未提交。")
    verify_product(page, name)


def open_form(page, args, password):
    stage("登录管理面并打开运行日志" if password else "复用管理面会话并打开运行日志")
    page.goto(form_url(args), timeout=30000)
    page.wait_for_timeout(3000)
    page.locator("#username:visible,#run-log-tab:visible").first.wait_for(timeout=30000)
    if not same_origin(page.url, args.site):
        raise Stop("登录页面来源变化，已停止。")
    first = time.time()
    if page.locator("#username:visible").count():
        if not password:
            raise Stop("管理面会话已失效，未重复登录。")
        page.locator("#username:visible").fill(args.user)
        page.locator("#value:visible").fill(password)
        page.wait_for_timeout(500)
        page.locator("div.loginformbutton:visible").click()
        first = time.time()
        page.wait_for_timeout(8000)
    run = page.locator("#run-log-tab:visible")
    run.wait_for(timeout=30000)
    close_reminder(page)
    stage("切换到按运行日志采集")
    run.click()
    page.wait_for_timeout(3000)
    stage("选择服务日志")
    page.locator("#log-type_radio_1:visible").click()
    page.locator(PICKERS).nth(1).wait_for()
    # 记录未被用户输入改变过的原始日历，时间锚点尽可能靠近控件初始化。
    initial = fields(page)
    observed = time.time()
    page.wait_for_timeout(1000)
    mode = page.locator("#show-type_radio_1:visible")
    if mode.count() == 1:
        mode.click()
        page.wait_for_timeout(2000)
    return first, observed, initial


def get_list_stats(page):
    """沿用 collect_logs.py 的整页 textContent 搜索，兼容独立页脚和没有布局框的容器。"""
    return page.evaluate(r"""() => {
        const found = [];
        const roots = document.querySelectorAll('.eui_doubleSelect');
        const hasCounts = text => /总计|Total/i.test(text) &&
            /(?:已选(?:择)?|selected(?:\s*records)?)\s*[:：]?\s*\d/i.test(text);
        let hidden = 0, busy = 0;
        for (const el of document.querySelectorAll('*')) {
            const raw = el.textContent || '';
            if (raw.length > 512) continue;
            const text = raw.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();
            if (text.length > 140 || !(/总计|Total/i.test(text) && /已选|Selected/i.test(text))) continue;
            // 只读直接承载计数的节点。祖先的 textContent 会包含已隐藏或加载中的旧页脚。
            if ([...el.children].some(child => hasCounts(child.textContent || ''))) continue;
            // 不依赖 getClientRects()。display:contents 的父节点没有自己的矩形。
            let invisible = getComputedStyle(el).visibility === 'hidden';
            for (let p = el; p && !invisible; p = p.parentElement) {
                invisible = getComputedStyle(p).display === 'none';
            }
            if (invisible) { hidden++; continue; }
            if (el.closest('[aria-busy=true]')) { busy++; continue; }
            // 一个外层节点可能将两个面板的计数连在一起，分别在子节点中读取。
            if ((text.match(/总计|Total/ig) || []).length !== 1 ||
                (text.match(/已选|Selected/ig) || []).length !== 1) continue;
            found.push({text, inside: !!el.closest('.eui_doubleSelect')});
        }
        return {found, hidden, busy, roots:roots.length};
    }""")


def parse_stats(text):
    # 搜索后页码回到第一页。01/4、01/1、31/1 分别是选中 0、0、3 条。
    # 选中数和页码也可能分属不同节点，之间有空格或完全连写。
    match = re.search(
        r"(?:总计|total(?:\s*records)?)\s*[:：]?\s*(\d+).*?"
        r"(?:已选(?:择)?|selected(?:\s*records)?)\s*[:：]?\s*(\d+)(\s*/\s*\d+)?",
        text, re.I)
    if not match:
        return None
    total, picked, pages = match.groups()
    if pages and len(picked) > 1 and picked.endswith("1"):
        picked = picked[:-1]
    return int(total), int(picked)


def counts(page, phase, *, before=None, expected=None):
    """两次读数一致后才使用。等待统计变化期间不点击全选、不重复提交。"""
    deadline = time.monotonic() + (12 if before is None else 6)
    previous = None
    while True:
        snapshot = get_list_stats(page)
        candidates = []
        for item in snapshot["found"]:
            pair = parse_stats(item["text"])
            if pair is not None:
                candidates.append((pair, item["inside"]))
        # 左右两侧都有统计时，搜索看左侧，移动后看右侧。
        current = candidates[-1 if expected is not None else 0] if candidates else None
        done = time.monotonic() >= deadline
        if current is not None and current == previous:
            (total, picked), inside = current
            if expected is not None:
                ready = picked == expected
            elif before is not None:
                ready = 0 < total < before
            else:
                ready = total > 0
            if ready or done:
                area = "控件内" if inside else "独立区域"
                note(f"{phase} 总计={total} 已选={picked} 统计位置={area}")
                return total, picked
        if done:
            note(f"{phase} 选择框数={snapshot['roots']} 统计节点数={len(snapshot['found'])} "
                 f"隐藏节点数={snapshot['hidden']} 加载中={snapshot['busy']} 可解析数={len(candidates)}")
            raise Stop(f"{phase}未读到稳定的列表统计，未提交。")
        previous = current
        page.wait_for_timeout(300)


def service_matches(page, keyword):
    # 管理面执行子串搜索。若列表可读，至少要有一个完整命中才能与历史记录核对。
    control = page.locator(".eui_doubleSelect:visible").first
    if not control.count():
        return True
    listed = control.evaluate(r"""root => {
        const panel = root.querySelector('.eui_doubleSelect_left') || root;
        const items = [...panel.querySelectorAll('li,[role=option]')]
            .filter(el => !el.closest('.eui_paging') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
            .map(el => el.innerText.trim()).filter(Boolean);
        if (items.length) return items;
        return panel.innerText.split(/\r?\n/).slice(2).map(line => line.trim())
            .filter(line => line && !/^(?:总计|已选|total\b|selected\b|[<>]+|[\d/\s]+$)/i.test(line));
    }""")
    return not listed or any(whole(keyword).search(name) for name in listed)


def search_service(page, keyword):
    """空产品或过滤后没有匹配项时继续检查下一个产品，不点击全选。"""
    close_reminder(page)
    before, picked = counts(page, "搜索前")
    if picked:
        raise Stop("搜索前列表已有选中对象，未提交。")
    if not before:
        return 0
    search = page.locator(".eui_doubleSelect_left input.eui_searchInput:visible").first
    if not search.count():
        search = page.locator("input.eui_searchInput:visible").first
    if not search.count():
        search = page.locator('input:is([placeholder*="name" i],[placeholder*="pod" i],[placeholder*="名称"],[type=search]):visible').first
    search.wait_for()
    for attempt in range(2):
        if attempt:
            note("搜索结果总数未变化，重新搜索一次。")
        search.fill(keyword)
        page.wait_for_timeout(500)
        search.press("Enter")
        page.wait_for_timeout(3000)
        total, picked = counts(page, "搜索后", before=before)
        if total != before:
            break
    if total >= before or picked:
        raise Stop("已有选项或未确认搜索生效，未全选。")
    if total and not service_matches(page, keyword):
        note("过滤结果均不含完整关键字，跳过该产品。")
        return 0
    return total


def matching_products(page, args):
    stage("逐个产品搜索服务")
    names = product_names(page)
    if args.product:
        if args.product not in names:
            raise Stop("--product 与产品选项不一致，未提交。")
        names = [args.product]
    hits = []
    for index, name in enumerate(names, 1):
        note(f"核对产品 {index}/{len(names)}")
        choose_product(page, name)
        total = search_service(page, args.pod)
        verify_product(page, name)
        if total:
            hits.append((name, total))
    note(f"已检查产品数={len(names)} 命中产品数={len(hits)}")
    if not hits:
        raise Stop("没有搜索到匹配的服务对象，未提交。")
    return hits, names


def select_service(page, args, total, searched):
    stage("核对产品并全选过滤后的对象")
    if not searched:
        choose_product(page, args.product)
        if search_service(page, args.pod) != total:
            raise Stop("目标产品下的搜索结果数量已变化，未全选。")
    verify_product(page, args.product)
    if counts(page, "全选前") != (total, 0):
        raise Stop("全选前列表已变化，未全选。")
    move = page.locator(".eui_doubleSelect_button_all2R:visible")
    if not move.count():
        move = button(page, ">>")
    if move.count() != 1 or not move.is_enabled():
        raise Stop("未找到唯一可用的全选按钮，未提交。")
    move.click()
    page.wait_for_timeout(2000)
    if counts(page, "全选后", expected=total)[1] != total:
        raise Stop("已选数量与搜索结果不一致，未提交。")
    verify_product(page, args.product)
    note(f"搜索结果及已选数量一致，数量={total}")


def set_period(page, period):
    stage("设置并复核采集时段")
    current = committed(page)
    if len(current) != 2:
        raise Stop("未找到一对日期框。")
    order = (1, 0) if current[1] and period[0] >= current[1] else (0, 1)
    for idx in order:
        value = period[idx]
        if not page.locator(ICONS).count():
            field = page.locator(PICKERS).nth(idx)
            field.fill(value)
            field.press("Tab")
            continue
        day, clock = value.split()
        page.locator(ICONS).nth(idx).click()
        panel = page.locator(PANEL)
        panel.wait_for()
        page.wait_for_timeout(800)
        cell = panel.locator(f'.eui-picker-inner-cell[title="{day}"]:not(.disabled):not([aria-disabled=true]):visible')
        for turn in range(19):
            if cell.count():
                break
            first = panel.locator(".eui-picker-inner-cell.current[title]:visible").first.get_attribute("title")
            if not first or day[:7] == first[:7] or turn == 18:
                raise Stop("日历中找不到指定日期，未提交。")
            direction = "prev" if day < first else "next"
            panel.locator(".eui-datepicker-btn-month-" + direction).click()
            page.wait_for_timeout(500)
        cell.first.click()
        page.wait_for_timeout(500)
        for col, part in enumerate(clock.split(":")):
            panel.locator(".eui-time-panel-column:visible").nth(col).locator(
                "li:visible:not(.disabled)").filter(has_text=exact(part)).first.click()
            page.wait_for_timeout(200)
        panel.locator(".eui-datetime-picker-footer-right button:visible").click()
        panel.wait_for(state="hidden")
        page.wait_for_timeout(800)
    verify_period(page, period)


def verify_period(page, period):
    if page.locator(PANEL).count() or committed(page) != period:
        raise Stop("页面实际起止时间与请求不一致，不提交默认时段。")


@dataclass
class Row:
    service: str
    span: str
    stamp: str
    filename: str
    status: str
    progress: str
    user: str = ""
    task_id: str = ""
    namespace: str = ""
    product: str = ""

    @property
    def key(self):
        # 进度和包名在采集过程中会变化，不能用来判断任务是否已存在。
        return (self.task_id, self.user, self.product, self.namespace, self.service, norm(self.span), norm(self.stamp))

    def covers(self, period):
        return bool(re.fullmatch(re.escape(period[0]) + r"\s*(?:to|至|到|[-~～–—])\s*" +
                                 re.escape(period[1]), norm(self.span), re.I))

    def belongs(self, args):
        if self.product and self.product != args.product:
            return False
        return (not self.user or self.user == args.user) and bool(whole(args.pod).search(self.service))

    @property
    def ready(self):
        return bool(exact(r"采集成功|任务成功|成功|已完成|采集完成|完成|success(?:ful)?|succeed(?:ed)?|completed|finish(?:ed)?").match(self.status))


def read_history(page):
    # 表头和正文可能在相邻的两张表。只在内存中解析，绝不打印原始单元格。
    tables = page.locator("table:visible").evaluate_all(r"""tables => tables.map(t => ({
        busy: !!t.closest('[aria-busy=true]') || !!t.querySelector('tbody[aria-busy=true]'),
        rows: [...t.rows].map(r => [...r.cells].map(c => c.textContent.trim().replace(/\s+/g,' ')))
    }))""")
    rows = []
    found = False
    for i, table in enumerate(tables):
        for h, labels in enumerate(table["rows"]):
            products = [i for i, label in enumerate(labels) if exact(r"产品(?:名称|名)?|product(?: name)?").match(label)]
            head = [v for i, v in enumerate(labels) if i not in products]
            def col(words):
                return next((k for k, v in enumerate(head) if re.search(words, v, re.I)), -1)
            service = col(r"采集范围|对象|服务名|scope|objects?|service name|pod name")
            span = col(r"时间范围|时间段|采集时间|日志时间|time range|time period|collection time")
            stamp = col(r"创建时间|创建于|^created(?: at| on| time)?$|create time|creation time")
            file = col(r"文件名|文件名称|日志包名称|^文件$|^(?:log |archive )?file(?:\s*name)?$")
            if min(service, span, stamp, file) < 0:
                continue
            found = True
            if table["busy"] or len(products) > 1:
                return None
            data = table["rows"][h+1:]
            if not data and i+1 < len(tables):
                if tables[i+1]["busy"]:
                    return None
                data = tables[i+1]["rows"]
            ns = col(r"命名空间|name\s*space")
            status = col(r"状态|status")
            progress = col(r"进度|progress")
            user = col(r"创建人|创建者|操作员|用户名|created by|creator|operator|user ?name")
            task_id = col(r"^(?:任务(?:ID|编号|号)|task (?:id|no\.?|number))$")
            for cells in data:
                if len(cells) <= 1:
                    continue
                product = ""
                if products:
                    index = products[0]
                    if len(cells) != len(labels) and index > 2:
                        # 状态、进度等列可能没有表头，只能从尾部反推固定的末尾列。
                        if index < len(labels) - 4:
                            return None
                        index += len(cells) - len(labels)
                    if not 0 <= index < len(cells) or not cells[index]:
                        return None
                    product = cells[index]
                    cells = cells[:index] + cells[index+1:]
                def at(n):
                    return cells[n] if 0 <= n < len(cells) else ""
                # EUI 可能省略状态、进度、耗时三个表头，但数据行仍然有 11 格。
                if (service, ns, span) == (0, 1, 2) and len(cells) == 11 and len(head) in (8, 9, 10, 11) and user < 0 and task_id < 0:
                    rows.append(Row(at(0), at(2), at(5), at(7), at(3), at(4), namespace=at(1), product=product))
                elif len(cells) == len(head) and (user < 0 or at(user)):
                    state = at(status)
                    if len(cells) == 8 and (service, ns, span, stamp, file) == (0, 1, 2, 3, 4) and status < 0:
                        if at(6) in ("", "-", "--", "—") and exact(r"(?:下载|Download)\s*(?:删除|Delete)?").match(at(7)):
                            state = "完成"
                    rows.append(Row(at(service), at(span), at(stamp), at(file), state, at(progress),
                                    at(user), at(task_id), at(ns), product))
            break
    return rows if found else None


def previous_rows(page, args):
    """不离开原来的采集表单。只有存在独立历史入口时，才在同一会话另开只读页。"""
    inline = read_history(page)
    if inline or button(page, HISTORY).count() != 1:
        return inline or [], stable_snapshot(page, inline)
    other = page.context.new_page()
    try:
        other.set_default_timeout(4500)
        other.goto(form_url(args), wait_until="domcontentloaded", timeout=9000)
        other.locator("#run-log-tab:visible,#username:visible").first.wait_for()
        if not same_origin(other.url, args.site) or other.locator("#username:visible").count():
            return [], False  # 不再次登录
        close_reminder(other)
        if not button(other, HISTORY).count():
            other.locator("#run-log-tab:visible").click()
            other.locator("#log-type_radio_1:visible").click()
        if args.product:
            choose_product(other, args.product)
        button(other, HISTORY).click()
        for _ in range(12):
            other.wait_for_timeout(250)
            rows = read_history(other)
            if rows:
                return rows, stable_snapshot(other, rows)
    except (BrowserError, Stop):
        pass
    finally:
        other.close()
    return [], False


def stable_snapshot(page, rows):
    if not rows or any(wall(r.stamp) is None for r in rows):
        return False
    page.wait_for_timeout(600)
    return [r.key for r in rows] == [r.key for r in (read_history(page) or [])]


def create(page, args):
    stage("点击开始采集，最多提交一次")
    dates = []
    def observe(response):
        if (response.ok and same_origin(response.url, args.site)
                and response.request.method in ("POST", "PUT", "PATCH")):
            try:
                dates.append(parsedate_to_datetime(response.headers.get("date", "")).timestamp() - time.time())
            except (TypeError, ValueError, OverflowError, OSError):
                pass

    verify_period(page, args.period)
    verify_product(page, args.product)
    page.on("response", observe)
    before = time.time()
    try:
        button(page, r"开\s*始\s*采\s*集|Start\s+Collection").click()
        confirmed = False
        confirm = page.locator("#testid-create-task-2nd-confirm-dialog-ok-btn:visible")
        dialogs = page.locator(DIALOG)
        for _ in range(60):
            page.wait_for_timeout(250)
            if confirm.count() == 1 and not confirmed:
                popup = dialogs.filter(has=confirm)
                text = " ".join(popup.all_text_contents())
                if (not re.search(r"日志|logs?", text, re.I)
                    or not re.search(r"时间范围|时间段|time (?:range|period|window)", text, re.I)
                    or not re.search(r"不在|超出|范围外|outside|out of|not within|exceed", text, re.I)
                    or re.search(r"修改|调整|切换|默认|授权|下载|change|default|download|authori[zs]|all logs", text, re.I)
                    or popup.locator("input,[role=checkbox]").count()):
                    raise Stop("无法识别二次确认内容，不自动继续。")
                verify_period(page, args.period)
                verify_product(page, args.product)
                confirmed = True
                confirm.click()
                continue
            receipt = dialogs.filter(has_text=re.compile(
                r"任务创建成功|成功创建任务|task (?:has been )?created successfully|successfully created (?:the )?task", re.I))
            if receipt.count():
                text = receipt.first.inner_text()
                task = re.search(r"(?:任务(?:编号|ID|号)|task (?:id|number|no\.?))\s*[:：#]\s*([a-z0-9_-]+)", text, re.I)
                ok = button(receipt, "确定|OK")
                if ok.count() != 1 or re.search(r"授权|下载|download|authori[zs]", text, re.I):
                    raise Stop("创建回执无法唯一确认，未重复提交。")
                ok.click()
                note("已收到创建成功提示，回执带编号=" + ("是" if task else "否"))
                return before, time.time(), dates, task.group(1) if task else "", True
            if not dialogs.count() and read_history(page) and _ >= 15:
                break
        if dialogs.count():
            raise Stop("出现未识别的提示，未重复提交。")
        note("未见明确创建回执，需严格匹配创建时间。")
        return before, time.time(), dates, "", False
    finally:
        page.remove_listener("response", observe)


@dataclass
class Clock:
    start: int
    end: int
    old_start: int
    old_end: int
    task_id: str
    confirmed: bool


def clock_for(initial, legacy, receipt):
    """仅校准任务的创建时钟，不修改用户选定的时段。窗口在回执时冻结。"""
    first, observed, values = initial
    before, after, dates, task_id, confirmed = receipt
    local = local_offset(before)
    # 对照 0.2.321 的条件，在本次提交上计算旧版的窗口，不重复调用采集接口。
    old_values, old_at = legacy
    old_utc = (len(old_values) == 2 and old_values[0] == old_values[1] and
               old_values[1] is not None and abs(old_values[1] - old_at) <= 90 and
               abs(old_values[1] - old_at - local) > 90)
    old_offset = (0 if old_utc else local) + (dates[-1] if dates and abs(dates[-1]) >= 1 else 0)
    old_start, old_end = math.floor(before + old_offset), math.floor(after + old_offset + 5)
    note(f"时钟对照 本机UTC偏移秒={local} 写响应Date数量={len(dates)} "
         f"末次Date偏差秒={round(dates[-1], 2) if dates else '无'} 旧版按UTC={int(old_utc)}")

    # Date 为整秒并可能由网关生成。若多个写响应相互冲突，不能让最后一个覆盖其它证据。
    stable = bool(dates) and max(dates) - min(dates) <= 2
    http = round(sum(dates)/len(dates) + 0.5) if stable else 0
    offset = local + http
    source = "本机显示时区+响应Date" if stable else "本机显示时区"
    start = math.floor(before + offset)
    end = math.floor(after + offset + 5)
    pair = [wall(title or default or value) for title, default, value in values]
    span = pair[1]-pair[0] if len(pair) == 2 and None not in pair else None
    if span in (0, 7200):
        # 初始结束框是平台的显示时钟。用采样时刻推算提交时刻，避免照搬本机时区。
        delta = pair[1] - observed
        note(f"初始控件 区间秒={span} 结束框相对UTC秒={round(delta, 2)}")
        # 只将接近真实时区的默认值用作锚点，不信任任意历史日期或手工设置过的值。
        reference = http if stable else 0
        zone = round((delta-reference)/900)*900
        drift = delta-(zone+reference)
        if -12*3600 <= zone <= 14*3600 and abs(drift) <= 180 and observed-first <= 30:
            # 日期框可能来自浏览器，创建时间却来自业务服务器。初始框贴近
            # 浏览器时钟时，保留提交响应测得的服务器偏差。
            lag = max(3, observed-first+2)
            if -lag <= drift <= 2 or (stable and -lag <= delta-zone <= 2):
                offset = zone + reference
                start = math.floor(before + offset)
                end = math.floor(after + offset + 5)
                source = "初始日历时区+响应Date" if stable else "初始日历时区"
            else:
                # 业务时钟与 HTTP 网关另有少量偏差。用日历采样与提交间隔推算，
                # 不把 180 秒当作历史任务的容差，也不在每次轮询时滑动窗口。
                start = math.floor(pair[1] + (before-observed))
                end = math.floor(pair[1] + (after-first) + 6)
                source = "初始日历实测偏差"
        else:
            note("日历初值不够新鲜，未用它推算时钟。")
    else:
        note("初始控件不是同值或默认两小时区间，不用它推算时钟。")
    note(f"匹配依据={source} 创建窗口宽度秒={end-start} 相对旧版起点偏移秒={start-old_start}")
    return Clock(start, end, old_start, old_end, task_id, confirmed)


def new_since_snapshot(rows, prior, clock):
    # 业务服务器、表单 JS 和网关的时钟可能都不一样。只有创建成功、
    # 提交前两次读取完全一致、旧列表仍在且只新增一条记录时才采用差集。
    if not clock.confirmed or clock.task_id or not prior or not prior.stable:
        return None
    keys = {r.key for r in rows}
    if not prior.issubset(keys) or len(rows) != len(prior)+1 or len(keys) != len(rows):
        return None
    fresh = next(r for r in rows if r.key not in prior)
    stamp = wall(fresh.stamp)
    if stamp is None or stamp <= max(wall(k[-1]) for k in prior):
        return None
    # 列表可能延迟加载更早的行。即使一条旧记录刚刚出现，也不能
    # 用列表差集把创建时间下限往前移。
    if not clock.end < stamp <= clock.end+180:
        return None
    return fresh


class Snapshot(set):
    def __init__(self, rows, stable):
        super().__init__(r.key for r in rows)
        self.stable = stable and len(self) == len(rows)


def match(rows, args, clock, prior, report=True):
    matches = []
    added = new_since_snapshot(rows, prior, clock)
    same_range = same_service = existing = unparsed = 0
    deltas = []
    for row in rows:
        if not row.covers(args.period):
            continue
        same_range += 1
        if not row.belongs(args):
            continue
        same_service += 1
        if row.key in prior:
            existing += 1
            continue
        stamp = wall(row.stamp)
        if stamp is None:
            unparsed += 1
        else:
            deltas.append(stamp-clock.start)
        if clock.task_id:
            valid = row.task_id == clock.task_id
        else:
            valid = stamp is not None and clock.start <= stamp <= clock.end
            if not valid and row is added:
                if report:
                    note("创建时钟不一致，依据成功回执与稳定旧列表中唯一新增且最新的一行核对。")
                valid = True
        if valid:
            matches.append(row)
    if report:
        note(f"历史行={len(rows)} 同时段={same_range} 其中同服务及账号={same_service} "
             f"提交前已有={existing} 创建时间无法解析={unparsed} 新版候选={len(matches)}")
        if deltas:
            nearest = min(deltas, key=abs)
            old_delta = nearest + clock.start - clock.old_start
            note(f"最近候选 相对旧版起点秒={old_delta} 旧版窗口宽度秒={clock.old_end-clock.old_start} "
                 f"相对新版起点秒={nearest} 旧版创建时间命中={int(0 <= old_delta <= clock.old_end-clock.old_start)}")
    if len(matches) > 1:
        raise Stop("同一服务、时段出现多个新任务，无法唯一确认，不下载。")
    if not matches:
        return None
    row = matches[0]
    if re.search(r"失败|取消|异常|终止|无日志|fail|error|unsuccessful|abort|cancel|no logs", row.status, re.I):
        raise Stop("平台采集失败、已取消或无日志。")
    return row


def await_task(page, args, clock, prior):
    stage("查找本次任务并等待日志包")
    deadline = time.monotonic() + args.timeout
    find_by = min(deadline, time.monotonic()+60)
    locked = None
    opened = False
    page.wait_for_timeout(1000)
    while time.monotonic() < deadline:
        rows = read_history(page)
        if rows is None:
            note("历史表暂未识别或仍在加载。")
        row = match(rows or [], args, clock, prior)
        if row:
            if locked is not None and row.key != locked:
                raise Stop("轮询期间任务身份变化，已停止。")
            locked = row.key
            progress = row.progress if re.fullmatch(r"\d{1,3}(?:\.\d+)?[%％]", row.progress) else "未显示"
            note(f"本次任务 进度={progress} 成功={int(row.ready)}")
            if row.ready and row.filename.lower().endswith(".zip"):
                return row
        if locked is None and time.monotonic() >= find_by:
            break
        history = button(page, HISTORY)
        refresh = button(page, r"刷新|Refresh")
        if not opened and rows is None and history.count() == 1 and history.is_enabled():
            history.click()
            opened = True
            page.wait_for_timeout(750)
            continue
        if refresh.count() == 1 and refresh.is_enabled():
            refresh.click()
        elif not opened and not row and history.count() == 1 and history.is_enabled():
            history.click()
            opened = True
        page.wait_for_timeout(max(1, int(min(args.poll, deadline-time.monotonic())*1000)))
    if locked is None:
        raise Stop("未确认本次新任务，未重复提交，也未下载旧包。")
    raise Stop("已找到任务，但未在限时内得到成功的 ZIP 包。")


def confirm_download(page, got):
    written = re.compile(r"书面授权|已获(?:得|取)?.{0,16}授权|written\s+(?:authori[zs]ation|consent|permission|approval)", re.I)
    dialogs = page.locator(DIALOG)
    valid = dialogs.filter(has_text=written, has=page.locator(PRIMARY))
    prompt = valid.filter(has_not=valid)
    yes = prompt.locator(PRIMARY).filter(has_text=exact("是|确定|确认|下载|Yes|OK|Confirm|Download"))
    for _ in range(60):
        if got:
            return
        if prompt.count() == 1 and yes.count() == 1:
            break
        page.wait_for_timeout(250)
    else:
        if dialogs.count():
            raise Stop("未识别唯一的书面授权下载提示，未自动确认。")
        return  # 直接下载尚未开始，继续等待下载事件
    box = prompt.locator(".warn-information-download-dialog-check-box:visible,.ah-download-confirm-dialog-checkbox:visible")
    if not box.count():
        box = prompt.locator(".eui_checkbox:visible").filter(has_text=written)
    if box.count() != 1 or prompt.locator('input[type=checkbox]').count() > 1 or prompt.locator(".eui_checkbox:visible").count() > 1:
        raise Stop("授权控件不唯一，已停止。")

    def checked():
        return box.evaluate("""b => {
            const input = b.matches('input[type=checkbox]') ? b : b.querySelector('input[type=checkbox]');
            if (input) return input.checked;
            const v = b.getAttribute('aria-checked') ?? b.querySelector('[aria-checked]')?.getAttribute('aria-checked');
            return v == null ? null : v === 'true';
        }""")

    def ready():
        return yes.is_enabled() and checked() is not False

    for item in [box.locator("input[type=checkbox]:visible"), box.locator(".eui_checkbox_span:visible"),
                 box.locator(".eui_checkbox_label:visible"), box]:
        if got or ready():
            break
        if checked() is True or item.count() != 1:
            continue
        try:
            item.click(timeout=1800)
        except BrowserTimeout:
            continue
        page.wait_for_timeout(850)
    for _ in range(10):
        if got:
            return
        if ready():
            note("授权控件已生效，确认下载。")
            yes.click(timeout=3000)
            return
        page.wait_for_timeout(200)
    raise Stop("书面授权未生效或下载按钮仍禁用，未强制确认。")


def download_source(url, site):
    """仅在检查下载事件时识别 Chromium 的对象 URL。网络请求仍限于原 HTTPS 站点。"""
    if url.startswith("blob:"):
        inner = url[5:]
        if inner.startswith("https://") and same_origin(inner, site) and urlsplit(inner).path.strip("/"):
            return "Blob", True
        return "Blob", False  # 包括 blob:null 和其它站点创建的对象
    if url.startswith("https://"):
        return "HTTPS", same_origin(url, site)
    return "其他", False


def clean_name(name):
    """仅用于比对，绝不直接用服务器返回的名字构造本地路径。"""
    value = unicodedata.normalize("NFC", unquote(name).strip())
    if not value or re.search(r'[/\\:\x00-\x1f\x7f\ufffd]', value):
        return ""
    return value.casefold()


def name_kind(actual, expected):
    value, wanted = clean_name(actual), clean_name(expected)
    if not value or not wanted or not wanted.endswith(".zip"):
        return "无效"
    if value == wanted:
        return "一致" if actual == expected else "规范化后一致"
    # 仅接受紧邻扩展名的浏览器重名后缀。日志包名中的秒和毫秒必须完整一致。
    base = re.sub(r" \([1-9]\d{0,5}\)(?=\.zip$)", "", value)
    if base == wanted:
        return "浏览器重名后缀"
    if re.fullmatch(r"(?:download|file|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\.zip)?", base):
        return "通用名"
    if re.fullmatch(r"log_\d{14}(?:\.\d+)?\.zip", base):
        return "其他任务包名"
    return "不一致"


def check_response(response, site, expected, evidence):
    """只记录点击后同源 ZIP 响应的印证结果，不保留 URL、文件名或响应正文。"""
    if response.status != 200 or not same_origin(response.url, site):
        return
    headers = response.headers
    mime = headers.get("content-type", "").split(";")[0].strip().lower()
    disposition = headers.get("content-disposition", "")
    if not disposition and mime not in ("application/zip", "application/x-zip-compressed", "application/octet-stream"):
        return
    msg = Message()
    msg["Content-Disposition"] = disposition
    declared = msg.get_filename() or ""
    path_name = urlsplit(response.url).path.rsplit("/", 1)[-1]
    wanted = clean_name(expected)
    names = [clean_name(n) for n in (declared, path_name)]
    conflict = any(n != wanted and re.fullmatch(r"log_\d{14}(?:\.\d+)?\.zip", n) for n in names)
    length = headers.get("content-length", "")
    size = int(length) if length.isdecimal() and len(length) <= 12 and not headers.get("content-encoding") else None
    evidence.append((bool(wanted and wanted in names and not conflict), size))


def verify_download(page, download, site, expected, evidence):
    transport, source_ok = download_source(download.url, site)
    page_ok = same_origin(page.url, site) and download.page is page
    kind = name_kind(download.suggested_filename, expected)
    note(f"下载核对 方式={transport} 页面同源={int(page_ok)} 下载同源={int(source_ok)} "
         f"建议文件名={kind} 同源文件响应数={len(evidence)}")
    if not page_ok or not source_ok:
        raise Stop("下载来源不符或无法验证，未保存。")
    if kind == "通用名":
        # 浏览器通用名不能单独证明身份。直链必须指向该文件；Blob 必须能
        # 唯一关联到一个带本次包名的同源文件响应，并在有长度时核对字节数。
        if transport == "HTTPS":
            path_name = urlsplit(download.url).path.rsplit("/", 1)[-1]
            if clean_name(path_name) != clean_name(expected):
                raise Stop("浏览器仅返回通用文件名，直链中没有本次任务包名，未保存。")
            note("已通过同源下载路径核对本次包名。")
        elif len(evidence) == 1 and evidence[0][0]:
            note("已通过唯一同源文件响应核对本次包名。")
            return evidence[0][1]
        else:
            raise Stop("浏览器仅返回通用文件名，无法从同源响应确认本次包名，未保存。")
    elif kind not in ("一致", "规范化后一致", "浏览器重名后缀"):
        raise Stop("下载文件名与本次历史任务不符，未保存。")
    return None


def save_zip(page, args, clock, prior, row):
    stage("复核下载行及授权提示")
    close_reminder(page)
    rows = read_history(page)
    for _ in range(12):
        if rows is not None:
            break
        page.wait_for_timeout(250)
        rows = read_history(page)
    fresh = match(rows or [], args, clock, prior, report=False)
    if not fresh or fresh.key != row.key or fresh.filename != row.filename or not fresh.ready:
        raise Stop("下载前任务行或文件已改变，未下载。")
    selected = page.locator("table:visible tr:visible")
    if fresh.product:
        product = re.compile(r"^\s*" + re.escape(fresh.product) + r"\s*$")
        selected = selected.filter(has=page.locator("td:visible,th:visible").filter(has_text=product))
    for value in (fresh.filename, fresh.stamp, fresh.span, fresh.service, fresh.namespace, fresh.user, fresh.task_id):
        if value:
            words = r"\s+".join(map(re.escape, value.split()))
            selected = selected.filter(has=page.locator("td:visible,th:visible").filter(has_text=exact(words)))
    link = selected.locator("a:visible,button:visible").filter(has_text=exact("下载|Download"))
    if selected.count() != 1 or link.count() != 1 or not same_origin(page.url, args.site):
        raise Stop("未能唯一定位本次任务的下载链接。")
    got, evidence = [], []

    def observe(response):
        try:
            check_response(response, args.site, fresh.filename, evidence)
        except (BrowserError, ValueError, TypeError, UnicodeError):
            evidence.append((False, None))

    def received(download):
        got.append(download)

    page.on("response", observe)
    page.on("download", received)
    try:
        link.click()
        confirm_download(page, got)
        if not got:
            page.wait_for_event("download", timeout=120000)
        if len(got) != 1:
            raise Stop("下载事件数量异常，未保存文件。")
        download = got[0]
        expected_size = verify_download(page, download, args.site, fresh.filename, evidence)
        if download.failure() is not None:
            raise Stop("浏览器未能完成下载，未保存文件。")
        path = download.path()
        # 浏览器可能把同一点击触发的多个下载事件分批通知。
        page.wait_for_timeout(250)
        if len(got) != 1:
            raise Stop("收到多个下载事件，未保存文件。")
    finally:
        page.remove_listener("response", observe)
        page.remove_listener("download", received)
    stage("验证 ZIP 并保存")
    size = path.stat().st_size
    if expected_size is not None and expected_size != size:
        raise Stop("下载字节数与同源文件响应不一致，未保存。")
    if not 0 < size <= 512*1024*1024 or not zipfile.is_zipfile(path):
        raise Stop("下载文件为空、超过 512 MiB 或不是 ZIP，未保存。")
    with zipfile.ZipFile(path) as archive:
        if not archive.infolist():
            raise Stop("日志压缩包不含文件。")
    # 使用本次运行独占目录和本地文件名，不把服务器文件名作为路径。
    filename = fresh.filename if re.fullmatch(r"log_\d{14}(?:\.\d{1,6})?\.zip", fresh.filename, re.I) else "logs.zip"
    if args.folder.resolve() != args.folder:
        raise Stop("日志目录已变化，未保存。")
    dest = args.folder / filename
    with path.open("rb") as src, dest.open("xb") as out:
        shutil.copyfileobj(src, out)
    note(f"成功，ZIP 已保存，字节数={size}")
    print("本地文件", dest)


def collect_product(page, args, initial, selected):
    initial321 = [wall(a or b or c) for a, b, c in fields(page)], time.time()
    set_period(page, args.period)
    stage("只读核对提交前的历史记录")
    prior = Snapshot(*previous_rows(page, args))
    close_reminder(page)
    for row in read_history(page) or []:
        if row.key not in prior:
            prior.stable = False
            prior.add(row.key)
    note(f"已记录旧任务数={len(prior)} 稳定快照={int(prior.stable)}")
    if counts(page, "提交前", expected=selected)[1] != selected:
        raise Stop("提交前已选数量与搜索结果不一致，未提交。")
    if not same_origin(page.url, args.site):
        raise Stop("页面来源已改变，未提交。")
    receipt = create(page, args)
    clock = clock_for(initial, initial321, receipt)
    row = await_task(page, args, clock, prior)
    save_zip(page, args, clock, prior, row)


def collect_products(context, args, password):
    """首个与后续命中项共用同一个循环，产品、搜索数量、保存目录始终成对传递。"""
    def new_page():
        page = context.new_page()
        page.set_default_timeout(15000)
        page.on("popup", lambda popup: popup.close())
        return page

    page = new_page()
    initial = open_form(page, args, password)
    hits, names = matching_products(page, args)
    failures = 0
    for index, (name, total) in enumerate(hits):
        stage(f"处理命中产品 {index+1}/{len(hits)}")
        item = argparse.Namespace(**vars(args))
        item.product = name
        if index:
            # 每次用新的空表单，避免复用上一个产品的已选对象或历史任务。
            page.close()
            page = new_page()
            initial = open_form(page, item, None)
            if set(product_names(page)) != set(names):
                raise Stop("产品列表已变化，停止本批采集。")
        try:
            select_service(page, item, total, searched=index == 0 and name == names[-1])
            if args.check_only:
                note("服务选择检查通过，未提交任务。")
                continue
            if len(hits) > 1:
                if args.folder.resolve() != args.folder:
                    raise Stop("运行目录已变化，未提交。")
                item.folder = args.folder / name
                item.folder.mkdir(mode=0o700, exist_ok=False)
            collect_product(page, item, initial, total)
        except Stop as exc:
            if len(hits) == 1:
                raise
            failures += 1
            note("当前产品停止：" + str(exc))
    if failures:
        raise Stop(f"未完成产品数={failures}，未重复提交。")


def run(args, password):
    stage("启动无头浏览器")
    with sync_playwright() as pw:
        browsers = [dict(channel="chrome"), dict(channel="msedge"), {}]
        if sys.platform.startswith("linux") and Path("/usr/bin/chromium").is_file():
            browsers.append(dict(executable_path="/usr/bin/chromium"))
        for launch_options in browsers:
            try:
                browser = pw.chromium.launch(**launch_options, headless=True, timeout=15000)
                break
            except BrowserError:
                continue
        else:
            raise Stop("无法启动 Chrome、Edge 或 Playwright Chromium，请检查本机浏览器。")
        try:
            context = browser.new_context(ignore_https_errors=not args.verify_tls, accept_downloads=True,
                                          service_workers="block")
            def same_site(route):
                if same_origin(route.request.url, args.site):
                    route.continue_()
                else:
                    route.abort("blockedbyclient")
            context.route("**/*", same_site)
            collect_products(context, args, password)
        finally:
            browser.close()


def main():
    global REPORT
    started = datetime.now()
    parser = argparse.ArgumentParser(description="OSMU 无头采集验证。只用于已获客户书面授权的日志，自动确认下载。")
    parser.add_argument("--url", help="HTTPS 管理面地址，省略则在启动前输入")
    parser.add_argument("--user", default="admin", help="登录账号，默认 admin")
    parser.add_argument("--password", help=argparse.SUPPRESS)  # 兼容旧用法，建议省略以免写入命令历史
    parser.add_argument("--pod", required=True, help="单个服务或 Pod 关键字")
    parser.add_argument("--product", help="只采集指定产品（区分大小写），省略则逐一采集所有命中产品")
    parser.add_argument("--start", required=True, help="管理面开始时间 YYYY-MM-DD HH:MM:SS")
    parser.add_argument("--end", required=True, help="管理面结束时间 YYYY-MM-DD HH:MM:SS")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parent / "logZip", help="默认脚本旁的 logZip")
    parser.add_argument("--timeout", type=int, default=300, help="最多等待采集完成的秒数，默认 300")
    parser.add_argument("--poll", type=int, default=5, help="轮询间隔秒数，默认 5")
    parser.add_argument("--check-only", action="store_true", help="只验证服务搜索和全选，不提交采集任务")
    parser.add_argument("--verify-tls", action="store_true", help="启用 HTTPS 证书校验，默认兼容自签名")
    args = parser.parse_args()
    args.period = [args.start, args.end]
    if any(wall(t) is None or t != norm(t) for t in args.period) or args.start >= args.end:
        raise Stop("请检查起止时间，格式为 YYYY-MM-DD HH:MM:SS，开始必须早于结束。")
    if not re.fullmatch(r"[a-zA-Z0-9\u3400-\u9fff][a-zA-Z0-9\u3400-\u9fff._-]{0,127}", args.pod):
        raise Stop("请提供单个有效的服务或 Pod 关键字。")
    if args.product is not None and not valid_product(args.product):
        raise Stop("请提供有效的产品名称，最多 64 个字符。")
    if not 1 <= args.poll <= 60 or not 1 <= args.timeout <= 3600:
        raise Stop("轮询间隔需为 1~60 秒，超时需为 1~3600 秒。")
    if args.check_only:
        print("仅检查搜索和选择，不创建任务、不下载。")
    else:
        print("仅用于已获客户书面授权的产品、服务与时段。每个命中产品将创建一次真实任务并自动确认下载。")
    args.url = (args.url or input("OSMU 地址（https://主机:端口）: ")).strip().rstrip("/")
    args.site = origin(args.url)
    parts = urlsplit(args.url)
    if parts.path or parts.query or parts.fragment:
        raise Stop("地址只保留 https://主机:端口，不要包含路径或查询参数。")
    env_password = os.environ.pop("OSMU_PASSWORD", "")
    password = args.password or env_password or getpass.getpass("OSMU 密码（输入时不显示）: ")
    del args.password, env_password
    if not password or not args.user:
        raise Stop("账号和密码不能为空。")
    args.folder = args.output.resolve() / started.strftime("probe_%Y%m%d_%H%M%S_%f")
    args.folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    diagnostic = args.folder / "diagnostic.txt"
    print("脱敏诊断文件", diagnostic)
    with diagnostic.open("x", encoding="utf-8-sig") as output:
        REPORT = output
        try:
            note("OSMU 多产品采集验证 v3")
            note(f"Python={sys.version_info.major}.{sys.version_info.minor} Playwright={version('playwright')}")
            run(args, password)
            return 0
        except Stop as exc:
            note("停止：" + str(exc))
        except BrowserTimeout:
            note("操作超时，步骤=" + STAGE)
        except Exception as exc:
            trace = exc.__traceback__
            line = 0
            while trace:
                if trace.tb_frame.f_code.co_filename == __file__:
                    line = trace.tb_lineno
                trace = trace.tb_next
            note(f"操作异常，步骤={STAGE} 类别={type(exc).__name__} 脚本行号={line}")
        finally:
            REPORT = None
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Stop as error:
        sys.exit(str(error))
    except (EOFError, KeyboardInterrupt):
        sys.exit("输入或运行已取消。")
    except (ValueError, OSError):
        sys.exit("请检查地址格式、输入值和输出目录权限。")
