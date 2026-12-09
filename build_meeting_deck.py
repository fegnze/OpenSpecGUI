# -*- coding: utf-8 -*-
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn
from lxml import etree

NAVY = RGBColor(0x1F, 0x2A, 0x44); BLUE = RGBColor(0x20, 0x56, 0xB3); GREEN = RGBColor(0x08, 0x73, 0x5F)
INK = RGBColor(0x22, 0x2B, 0x30); MUTED = RGBColor(0x5D, 0x68, 0x6D)
SOFT = RGBColor(0xF1, 0xF4, 0xF3); BLUE_SOFT = RGBColor(0xE5, 0xEC, 0xFB); GREEN_SOFT = RGBColor(0xDC, 0xEF, 0xE9)
AMBER = RGBColor(0x8A, 0x5A, 0x00); AMBER_SOFT = RGBColor(0xFB, 0xF0, 0xD6); WHITE = RGBColor(255, 255, 255)
FONT = "PingFang SC"

prs = Presentation()
prs.slide_width = Inches(13.333); prs.slide_height = Inches(7.5)
BLANK = prs.slide_layouts[6]
state = {"n": 0}

def set_font(run, size, bold=False, color=INK):
    run.font.size = Pt(size); run.font.bold = bold; run.font.color.rgb = color
    rPr = run._r.get_or_add_rPr()
    for tag in ("a:latin", "a:ea", "a:cs"):
        for old in rPr.findall(qn(tag)): rPr.remove(old)
    for tag in ("a:latin", "a:ea"):
        el = etree.SubElement(rPr, qn(tag)); el.set("typeface", FONT)

def bullet(p, char="•", indent=0.22):
    pPr = p._p.get_or_add_pPr()
    pPr.set("marL", str(int(Inches(indent)))); pPr.set("indent", str(int(-Inches(indent))))
    bu = etree.SubElement(pPr, qn("a:buChar")); bu.set("char", char)

def textbox(slide, x, y, w, h, paras, anchor=MSO_ANCHOR.TOP, margin=0.05):
    box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = box.text_frame; tf.word_wrap = True; tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = Inches(margin); tf.margin_top = tf.margin_bottom = Inches(0.03)
    first = True
    for item in paras:
        if isinstance(item, str): item = {"text": item}
        p = tf.paragraphs[0] if first else tf.add_paragraph(); first = False
        r = p.add_run(); r.text = item["text"]; set_font(r, item.get("size", 16), item.get("bold", False), item.get("color", INK))
        p.alignment = item.get("align", PP_ALIGN.LEFT)
        p.space_after = Pt(item.get("space", 4))
        if item.get("bullet"): bullet(p)
    return box

def rect(slide, x, y, w, h, fill, shape=MSO_SHAPE.RECTANGLE, radius=None):
    s = slide.shapes.add_shape(shape, Inches(x), Inches(y), Inches(w), Inches(h))
    s.fill.solid(); s.fill.fore_color.rgb = fill; s.line.fill.background(); s.shadow.inherit = False
    if radius is not None and shape == MSO_SHAPE.ROUNDED_RECTANGLE: s.adjustments[0] = radius
    return s

def new_slide(title, subtitle=None, notes=None, section=None):
    slide = prs.slides.add_slide(BLANK); state["n"] += 1
    rect(slide, 0, 0, 0.18, 7.5, BLUE)
    if section: textbox(slide, 0.6, 0.32, 8, 0.3, [{"text": section, "size": 12, "bold": True, "color": BLUE}])
    textbox(slide, 0.6, 0.58, 12.1, 0.8, [{"text": title, "size": 28, "bold": True, "color": NAVY}])
    if subtitle: textbox(slide, 0.6, 1.3, 12.1, 0.4, [{"text": subtitle, "size": 14, "color": MUTED}])
    textbox(slide, 0.6, 7.08, 9, 0.28, [{"text": "AI & Agent 研讨会 · 团队内部", "size": 10, "color": MUTED}])
    textbox(slide, 11.9, 7.08, 0.9, 0.28, [{"text": str(state["n"]), "size": 10, "color": MUTED, "align": PP_ALIGN.RIGHT}])
    if notes: slide.notes_slide.notes_text_frame.text = notes
    return slide

def card(slide, x, y, w, h, title, lines, accent=BLUE, fill=SOFT, title_size=18, size=15):
    rect(slide, x, y, w, h, fill, MSO_SHAPE.ROUNDED_RECTANGLE, 0.04)
    rect(slide, x, y + 0.14, 0.07, h - 0.28, accent)
    paras = [{"text": title, "size": title_size, "bold": True, "color": NAVY, "space": 6}]
    for ln in lines: paras.append({"text": ln, "size": size, "color": INK, "bullet": True, "space": 4})
    textbox(slide, x + 0.22, y + 0.1, w - 0.36, h - 0.2, paras)

TODO = ("待填", "待补充", "待评估", "待会上")
def table(slide, x, y, widths, rows, size=12, header_size=12, row_h=0.42):
    nrows, ncols = len(rows), len(widths)
    shape = slide.shapes.add_table(nrows, ncols, Inches(x), Inches(y), Inches(sum(widths)), Inches(row_h * nrows))
    tbl = shape.table
    tblPr = tbl._tbl.tblPr
    for attr in ("bandRow", "firstRow"): tblPr.set(attr, "0")
    sid = tblPr.find(qn("a:tableStyleId"))
    if sid is not None: sid.text = "{2D5ABB26-0587-4C30-8999-92F81FD0307C}"
    for j, w in enumerate(widths): tbl.columns[j].width = Inches(w)
    for i, row in enumerate(rows):
        tbl.rows[i].height = Inches(row_h)
        for j, val in enumerate(row):
            cell = tbl.cell(i, j); cell.margin_left = cell.margin_right = Inches(0.08)
            cell.margin_top = cell.margin_bottom = Inches(0.04); cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            cell.text_frame.word_wrap = True
            r = cell.text_frame.paragraphs[0].add_run(); r.text = val
            todo = i > 0 and any(val.startswith(m) for m in TODO)
            cell.fill.solid()
            if i == 0: set_font(r, header_size, True, WHITE); cell.fill.fore_color.rgb = NAVY
            elif todo: set_font(r, size, False, AMBER); cell.fill.fore_color.rgb = AMBER_SOFT
            else: set_font(r, size, j == 0, INK); cell.fill.fore_color.rgb = WHITE if i % 2 else SOFT
    return tbl

def pill(slide, x, y, w, text, fill=AMBER_SOFT, color=AMBER, size=11):
    rect(slide, x, y, w, 0.3, fill, MSO_SHAPE.ROUNDED_RECTANGLE, 0.5)
    textbox(slide, x, y + 0.02, w, 0.26, [{"text": text, "size": size, "bold": True, "color": color, "align": PP_ALIGN.CENTER}], MSO_ANCHOR.MIDDLE, 0.02)

# 1 标题
s = prs.slides.add_slide(BLANK); state["n"] += 1
rect(s, 0, 0, 13.333, 7.5, NAVY); rect(s, 0.9, 2.2, 0.09, 2.2, BLUE)
textbox(s, 1.2, 2.05, 11, 1.6, [{"text": "AI & Agent 在业务开发中的", "size": 40, "bold": True, "color": WHITE, "space": 2},
                                {"text": "使用现状、整合与规范方案", "size": 40, "bold": True, "color": WHITE}])
textbox(s, 1.2, 3.85, 11, 0.6, [{"text": "研讨会：方案与落地评估 · 寻求垂直渗透", "size": 20, "color": RGBColor(0xC9, 0xD6, 0xF2)}])
textbox(s, 1.2, 5.9, 11, 0.8, [{"text": "主持：（待填）　　时间：（待填）　　时长建议 90 分钟", "size": 14, "color": RGBColor(0xC9, 0xD6, 0xF2)},
                               {"text": "标有「待填」的位置需要会前或会上补充，其余内容来自团队已有的实践", "size": 12, "color": RGBColor(0x9F, 0xB0, 0xD6)}])
s.notes_slide.notes_text_frame.text = "开场：说明这是一次研讨而不是汇报。文档里琥珀色的「待填」是需要大家补充的信息，会前请先填好第 4、7 页。"

# 2 目标
s = new_slide("今天要达成什么", "三个产出，会后可以直接落到分工和时间表", section="会议目标",
    notes="强调三个产出都要有明确结论。第三项要在会上选出试点，不要留到会后。")
card(s, 0.6, 1.95, 3.95, 2.7, "① 对齐现状", ["我们在用哪些 AI/Agent 工具", "用在业务开发的哪些环节", "卡在哪里：成本、质量、协作、安全"], BLUE, BLUE_SOFT, 20, 17)
card(s, 4.7, 1.95, 3.95, 2.7, "② 定整合与规范方向", ["是否用统一机制管理团队的 Agent 能力", "使用、准入、变更三类规范是否采纳", "谁来维护，怎样保证可持续"], GREEN, GREEN_SOFT, 20, 17)
card(s, 8.8, 1.95, 3.95, 2.7, "③ 选垂直渗透试点", ["从候选场景中选 1–2 个先做", "给出落地评估：价值、成本、风险、依赖", "明确负责人和第一个检查点"], AMBER, AMBER_SOFT, 20, 17)
textbox(s, 0.6, 5.0, 12.1, 0.6, [{"text": "不在今天范围：模型与产品选型对比、采购与预算审批（可作为后续议题）", "size": 13, "color": MUTED}])

# 3 议程
s = new_slide("议程与时间分配", "建议 90 分钟，可按讨论情况调整", section="会议目标",
    notes="时间留给第 5、6 项最多：试点选择和决策是会议的核心。现状部分尽量会前填表，会上只讨论差异。")
table(s, 0.6, 1.9, [0.7, 4.4, 1.2, 5.8], [
    ["#", "环节", "时长", "要产出的结论"],
    ["1", "现状盘点：工具、用途、成本、问题", "15 分钟", "共识的现状清单（会前已填表，只讨论差异）"],
    ["2", "问题与渗透度：我们现在处在哪一档", "15 分钟", "各环节的渗透度初判，找出差距最大的环节"],
    ["3", "整合方案：统一机制与分层", "15 分钟", "是否采用统一机制；原生机制如何共存"],
    ["4", "规范方案：使用、准入、变更", "10 分钟", "三类规范的条款与维护人"],
    ["5", "垂直渗透：候选场景与落地评估", "25 分钟", "选出 1–2 个试点"],
    ["6", "决策、分工与下一步", "10 分钟", "负责人、时间表、第一个检查点"]], 14, 13, 0.62)

# 4 现状盘点
s = new_slide("现状盘点：我们在用什么", "请会前填写；已知信息已预填，不确定的留空", section="一、现状",
    notes="会前把表发给大家填。会上不逐行念，只讨论：哪些工具重复？哪些用途没人覆盖？成本是否在可接受范围？")
table(s, 0.6, 1.85, [2.2, 2.8, 1.25, 1.25, 1.3, 3.3], [
    ["工具 / 宿主", "主要用途", "使用人数", "使用频率", "月成本", "主要问题"],
    ["Codex", "开发、重构、测试（待补充）", "待填", "待填", "待填", "待填"],
    ["Claude Code", "开发、评审、文档（待补充）", "待填", "待填", "待填", "待填"],
    ["DeepSeek Harness", "桌面 Agent、缺陷处理（待补充）", "待填", "待填", "待填", "待填"],
    ["飞书 CLI / Skills", "读写飞书文档、查缺陷", "待填", "待填", "待填", "授权需每人完成一次"],
    ["Google Workspace CLI", "读写 Drive 与 Docs", "待填", "待填", "待填", "授权需每人完成一次"],
    ["MCP（CV 测试一服）", "查询与修改测试环境数据", "待填", "待填", "待填", "目前仅一个环境"],
    ["其他（待补充）", "待补充", "待填", "待填", "待填", "待填"]], 12, 12, 0.52)
textbox(s, 0.6, 6.25, 12.1, 0.6, [{"text": "已确认：Codex、Claude Code、DeepSeek Harness 三个宿主都已接入统一的团队能力机制（见第 10 页）。使用人数、成本、频率需要各负责人补充。", "size": 13, "color": MUTED}])

# 5 已有积累
s = new_slide("已经沉淀下来的东西", "可以确认的事实，来自两个仓库的实际内容", section="一、现状",
    notes="这一页的目的是让大家看到：团队已经不是从零开始。Skill 和规范都有积累，问题在于分散、没有统一管理。")
card(s, 0.6, 1.95, 3.95, 3.1, "WorldTourCasino 仓库", ["15 个项目 Skill：卡片赛季更新、活动创建、飞书文档、分支归档、代码评审等", "13 份正式规范，33 个已归档变更，另有 8 个进行中", "规范驱动开发（OpenSpec）已是日常流程"], BLUE, BLUE_SOFT)
card(s, 4.7, 1.95, 3.95, 3.1, "Agent Workbench", ["10 项团队能力：Skill 3、MCP 1、Tool 2、基础规范 4", "覆盖三个 Agent 宿主，27 个「能力 × 宿主」状态可见", "33 个已归档变更，每项都有提案、设计与验收记录"], GREEN, GREEN_SOFT)
card(s, 8.8, 1.95, 3.95, 3.1, "还缺什么", ["仓库内的 Skill 尚未全部纳入统一分发和验收", "测试环境 MCP 只有一个（CV 测试一服）", "没有团队级的使用度量，只有各机器上的状态"], AMBER, AMBER_SOFT)
textbox(s, 0.6, 5.3, 12.1, 0.8, [{"text": "结论：基础已经有了，下一步的重点不是再造工具，而是把分散的能力管起来，并让它深入具体业务环节。", "size": 15, "bold": True, "color": NAVY}])

# 6 痛点
s = new_slide("实践中暴露的真实问题", "不是假设，都在落地过程中发生过", section="一、现状",
    notes="每一条都对应一次真实事件。重点是第三条：Agent 执行不是确定性的，需要用测试和检查去约束，这决定了我们规范的写法。")
table(s, 0.6, 1.85, [2.6, 4.9, 4.6], [
    ["问题", "表现", "后果"],
    ["配置散落、版本不一", "同一能力在三个宿主里的安装位置和写法各不相同", "出了问题无从对比，成员各自配置"],
    ["能力与仓库绑死", "提交 Skill、规则文档、脚本在仓库里有多份副本", "规则分叉，改一处要改多处"],
    ["Agent 执行不确定", "安装器误删其他宿主的副本；先写「未达成」再让人补授权；时间戳靠估算", "每次靠事后发现、补约束修复"],
    ["验收有盲区", "MCP 能否真调通、授权是否生效，工作台看不到", "只能信 Agent 的汇报"],
    ["凭据与授权难分发", "团队令牌、OAuth 客户端不能入库，个人授权要各自完成", "上手门槛高，容易出现授权缺失"]], 13, 12, 0.8)

# 7 渗透度
s = new_slide("渗透度：各环节处在哪一档", "先看清现状，再决定往哪里深入。初判来自已有事实，请会上校准", section="二、渗透度",
    notes="请大家在会上直接改这张表。重点找出「用得多但没有统一规范」和「业务价值大但还在 L0–L1」的环节。")
table(s, 0.6, 1.85, [2.3, 3.4, 1.5, 1.6, 3.3], [
    ["业务环节", "现状依据", "当前档位", "目标档位", "备注"],
    ["需求与设计", "待补充", "待填", "待填", "待填"],
    ["功能开发", "待补充", "待填", "待填", "待填"],
    ["测试环境造数据", "建号 Skill + CV 测试一服 MCP", "L3（初判）", "待填", "仅一个环境"],
    ["提交与评审", "提交已统一；代码评审 Skill 仍在仓库内", "L3 / L2（初判）", "待填", "评审尚未统一分发"],
    ["缺陷处理", "飞书缺陷 Agent，三宿主可用", "L3（初判）", "待填", "缺成功率度量"],
    ["文档与知识", "飞书、Google 文档读写工具", "L2（初判）", "待填", "待填"],
    ["发布与运维", "待补充", "待填", "待填", "待填"]], 12, 12, 0.52)
textbox(s, 0.6, 6.05, 12.1, 0.9, [{"text": "档位含义：L0 未使用　L1 个人零散使用　L2 团队有统一入口与规范　L3 有业务专属能力（含业务数据与环境）　L4 流程闭环（自动触发、结果可验收、有度量）", "size": 12, "color": MUTED}])

# 8 垂直分层
s = new_slide("垂直渗透是什么：四层结构", "团队投入应该集中在上面两层，下面两层是通用的", section="二、渗透度",
    notes="这一页解释「垂直渗透」。宿主和模型是通用的，团队不应该在这里投入开发；价值在第三、四层：把业务知识和业务环境变成 Agent 能直接用的能力。")
layers = [
    ("④ 业务数据与环境", "测试服、模拟服、高性能服的管理接口（MCP）；业务数据面", GREEN, GREEN_SOFT, "团队投入"),
    ("③ 业务垂直能力", "建号、缺陷处理、活动创建、赛季更新……绑定具体业务仓库", GREEN, GREEN_SOFT, "团队投入"),
    ("② 团队基线", "规范驱动开发、提交规则、可移植路径、文档与云盘工具", BLUE, BLUE_SOFT, "统一机制"),
    ("① 宿主与模型", "Codex、Claude Code、DeepSeek Harness；成员也可自选插件", MUTED, SOFT, "通用，不开发"),
]
y = 1.9
for name, desc, accent, fill, tag in layers:
    rect(s, 0.6, y, 9.0, 1.0, fill, MSO_SHAPE.ROUNDED_RECTANGLE, 0.06)
    rect(s, 0.6, y + 0.12, 0.08, 0.76, accent)
    textbox(s, 0.85, y + 0.08, 6.6, 0.4, [{"text": name, "size": 17, "bold": True, "color": NAVY}])
    textbox(s, 0.85, y + 0.5, 6.9, 0.45, [{"text": desc, "size": 13, "color": INK}])
    pill(s, 7.9, y + 0.35, 1.5, tag, WHITE, accent, 12)
    y += 1.15
card(s, 9.9, 1.9, 2.85, 4.45, "怎么看", ["越往上越贴业务，价值越高，也越难复制", "渗透的深度，主要取决于第③④层", "仓库里已有的 Skill 多数属于③，还没有被统一管理"], AMBER, AMBER_SOFT, 17, 15)

# 9 整合方案
s = new_slide("整合方案：一个统一机制", "以能力为单位：声明 → 分发 → 执行 → 记录 → 验收", section="三、整合方案",
    notes="核心思想：工作台只管「该有什么」，由 Agent 自己去做出来，再由工作台独立验收。验收只看结果，不绑定达成方式，所以和宿主原生机制天然兼容，成员自选的插件不受影响。")
steps = [("声明", "能力要达到的状态与验证标准"), ("分发", "带版本和摘要的提示词"), ("执行", "各宿主的 Agent 按提示词完成"), ("记录", "Agent 按固定格式汇报"), ("验收", "只读检查 + 版本摘要比对")]
x = 0.6
for i, (name, desc) in enumerate(steps):
    rect(s, x, 1.95, 2.2, 1.55, BLUE_SOFT if i != 4 else GREEN_SOFT, MSO_SHAPE.ROUNDED_RECTANGLE, 0.06)
    textbox(s, x + 0.1, 2.05, 2.0, 0.45, [{"text": name, "size": 20, "bold": True, "color": NAVY, "align": PP_ALIGN.CENTER}])
    textbox(s, x + 0.1, 2.6, 2.0, 0.85, [{"text": desc, "size": 13, "color": INK, "align": PP_ALIGN.CENTER}])
    if i < 4:
        a = s.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW, Inches(x + 2.24), Inches(2.55), Inches(0.28), Inches(0.35))
        a.fill.solid(); a.fill.fore_color.rgb = MUTED; a.line.fill.background()
    x += 2.54
card(s, 0.6, 3.85, 3.95, 2.6, "工作台分发，Agent 执行", ["不让工作台去适配每个宿主", "宿主升级时不用改工作台", "一份团队能力，三个宿主都有"], BLUE, SOFT)
card(s, 4.7, 3.85, 3.95, 2.6, "能力自成整体", ["脚本、规则、凭据随能力走", "不依赖业务仓库里的副本", "换仓库、换分支不用重新搭"], GREEN, SOFT)
card(s, 8.8, 3.85, 3.95, 2.6, "与原生机制共存", ["不禁止成员使用各宿主的原生插件", "团队只管约定的那部分，受管区块之外不动", "验收只看结果，不管谁达成的"], AMBER, SOFT)

# 10 已验证
s = new_slide("落地评估（一）：已经验证了什么", "区分「已验证」和「未验证」，避免高估", section="三、整合方案",
    notes="诚实地讲：已验证的是机制本身能跑通；未验证的是在更多业务环节和更多成员身上的效果。这决定了后面试点的设计。")
table(s, 0.6, 1.85, [4.0, 2.0, 6.1], [
    ["项目", "状态", "依据"],
    ["三个宿主的接入与升级", "已验证", "第二台设备上 27 个「能力 × 宿主」状态全部为已接入"],
    ["应用自身的整包升级", "已验证", "0.9.33 升级到 0.9.34，项目、授权与能力状态均保持不变"],
    ["能力与仓库解耦", "已验证", "OpenSpec 基线、提交能力的仓库迁移已在主分支完成一次"],
    ["变更可追溯", "已验证", "33 个已归档变更，每项有提案、设计、验收记录"],
    ["调用型验收（MCP 真实调用等）", "未验证", "现在只检查文件、版本与仓库状态，调用结果靠 Agent 汇报"],
    ["多成员、多业务环节的效果", "未验证", "目前主要由一名成员维护和验证，缺使用度量"],
    ["多测试环境（二服、三服、模拟服、高性能服）", "未验证", "目前只有 CV 测试一服的 MCP"]], 13, 12, 0.6)

# 11 规范
s = new_slide("规范方案：三类规范", "建议条款，请会上逐条确认；每类需要一个维护人", section="四、规范方案",
    notes="规范要少而可检查。每一条都应该能落到测试、探测或记录字段里，否则就是口号。维护人在会上定。")
card(s, 0.6, 1.95, 3.95, 4.0, "使用规范（成员）", ["团队能力统一通过工作台接入", "个人插件和配置自由，但不改动受管区块", "涉及凭据的操作走授权流程，不入库、不写进提示词", "遇到状态异常，复制升级提示词重新对齐"], BLUE, BLUE_SOFT, 18, 15)
card(s, 4.7, 1.95, 3.95, 4.0, "能力准入规范（维护者）", ["必须有目标状态、验证标准、接入/升级/解除三份提示词", "自成整体，不依赖仓库里的副本", "有版本和内容摘要，改内容就升版本", "含团队凭据的能力仅限内部分发"], GREEN, GREEN_SOFT, 18, 15)
card(s, 8.8, 1.95, 3.95, 4.0, "变更规范（所有人）", ["能力和提示词的变更走规范驱动流程：提案、实施、验收、归档", "改业务仓库的能力，只在主分支做一次", "Agent 不强制推送，更新分支只用 pull --rebase", "约束尽量写成可自动检查的测试"], AMBER, AMBER_SOFT, 18, 15)
for px in (0.6, 4.7, 8.8): pill(s, px, 6.2, 3.95, "维护人：待会上确定", AMBER_SOFT, AMBER, 12)

# 12 候选场景
s = new_slide("垂直渗透：候选场景与初判", "每个场景都有现有基础，缺口决定工作量；优先级请会上讨论", section="五、垂直渗透与落地评估",
    notes="按「已有基础大、缺口小、业务价值高」排序。最后一行留给大家补充你们认为最有价值但我没有看到的环节。")
table(s, 0.6, 1.85, [2.4, 3.3, 3.6, 2.8], [
    ["候选场景", "现有基础", "主要缺口", "优先级（待讨论）"],
    ["测试环境造数据（建号）", "建号 Skill、CV 测试一服 MCP", "二服、三服、模拟服、高性能服、DH 各服的 MCP", "待填"],
    ["缺陷处理", "飞书缺陷 Agent，三宿主可用", "处理成功率、回写质量的度量", "待填"],
    ["活动 / 赛季配置更新", "仓库内已有活动创建、赛季更新 Skill", "尚未纳入统一分发与验收", "待填"],
    ["提交与代码评审", "提交能力已统一", "代码评审 Skill 仍在仓库内", "待填"],
    ["文档与知识沉淀", "飞书、Google 文档工具", "文档与规范的联动尚未设计", "待填"],
    ["（待补充）", "待补充", "待补充", "待填"]], 13, 12, 0.62)

# 13 评估与度量
s = new_slide("落地评估（二）：怎么评估与度量", "同一套标准评估每个候选场景，并在试点后用指标看效果", section="五、垂直渗透与落地评估",
    notes="评估表会上每人独立打分再汇总，避免被先发言的人带偏。度量指标里，目前只有接入覆盖率能直接看到，而且只是单机视角，团队汇总需要补。")
table(s, 0.6, 1.85, [1.7, 4.3], [
    ["评估维度", "要回答的问题（各 1–5 分）"],
    ["业务价值", "节省多少时间，或提升多少质量"],
    ["可行性", "现有能力和数据能否直接用"],
    ["实施成本", "需要多少人天，谁来做"],
    ["风险", "误操作影响、数据与凭据安全"],
    ["依赖", "是否依赖其他团队或环境就绪"]], 13, 12, 0.62)
table(s, 6.9, 1.85, [1.9, 4.0], [
    ["建议指标", "现状"],
    ["接入覆盖率", "各机器可见，无团队汇总"],
    ["使用次数", "暂无统计"],
    ["单任务耗时对比", "待试点时测量"],
    ["缺陷处理成功率", "暂无统计"],
    ["返工率 / 回滚率", "待补充"]], 13, 12, 0.62)
textbox(s, 0.6, 5.85, 12.1, 0.9, [{"text": "提示：先定指标再做试点，否则试点结束时只能谈感受。试点至少要有一个「做之前」的基线数据。", "size": 14, "bold": True, "color": NAVY}])

# 14 风险
s = new_slide("风险与对策", "这些问题都已经出现过或可以预见，对策都是具体动作", section="五、垂直渗透与落地评估",
    notes="这些风险不是方向问题，而是方案本身需要继续改进的地方。每一条对策都应该落到一个动作和一个负责人。")
table(s, 0.6, 1.85, [2.4, 4.4, 5.3], [
    ["风险", "表现", "对策"],
    ["Agent 执行不确定", "误删他人副本、先写未达成、估算时间戳", "把约束写成测试与检查；提示词带版本核对"],
    ["验收有盲区", "MCP 能否调通、授权是否生效看不到", "增加只读的调用型检查，由工作台自己运行"],
    ["维护集中在一人", "新增能力、修复都依赖同一个人", "让第二个人独立做一次新增能力，补齐上手文档"],
    ["凭据暴露面", "团队令牌随应用包分发", "仅限内部；令牌可轮换；评估最小权限与只读账号"],
    ["成员采纳度", "个人习惯不同，不愿换", "一键接入降低成本；不禁用原生机制"]], 13, 12, 0.8)

# 15 路径
s = new_slide("落地路径（建议）", "按阶段推进，每阶段有可检查的产出；负责人与时间会上确定", section="五、垂直渗透与落地评估",
    notes="路径是建议，不是承诺。近期的三件事成本最低、收益最直接，建议会后立刻启动。")
card(s, 0.6, 1.95, 3.95, 4.0, "近期（1–2 周）", ["完成现状盘点表", "补齐测试环境 MCP，加入建号环境清单", "为 MCP 和授权加调用型检查", "确定试点场景与基线指标"], BLUE, BLUE_SOFT, 20, 16)
card(s, 4.7, 1.95, 3.95, 4.0, "中期（1–2 个月）", ["仓库内已有 Skill 纳入统一分发与验收", "第二个人独立新增一项能力", "做出团队级的接入与使用汇总", "试点结束后用指标复盘"], GREEN, GREEN_SOFT, 20, 16)
card(s, 8.8, 1.95, 3.95, 4.0, "长期（一个季度以上）", ["重点环节从 L3 推进到 L4：自动触发、结果可验收", "规范与能力随业务演进持续维护", "按复盘结果决定扩大或收缩范围"], AMBER, AMBER_SOFT, 20, 16)
for px in (0.6, 4.7, 8.8): pill(s, px, 6.2, 3.95, "负责人 / 时间：待会上确定", AMBER_SOFT, AMBER, 12)

# 16 决策
s = new_slide("需要会上决策的事项", "每一项都要有结论：同意 / 修改 / 否决", section="六、决策与分工",
    notes="逐条过。没有结论的事项记录为待办并指定人和时间，不留空。")
table(s, 0.6, 1.85, [0.7, 7.6, 3.8], [
    ["#", "决策事项", "结论（会上填）"],
    ["1", "确认以统一的能力机制管理团队 Agent 能力，同时不禁用各宿主的原生机制", "待填"],
    ["2", "采纳使用、准入、变更三类规范，并确定每类的维护人", "待填"],
    ["3", "从候选场景中选定 1–2 个垂直渗透试点", "待填"],
    ["4", "确定度量指标和试点前的基线数据由谁收集", "待填"],
    ["5", "测试环境 MCP 的补齐顺序与负责人", "待填"],
    ["6", "下一次检查点的时间与形式", "待填"]], 14, 13, 0.62)

# 17 分工
s = new_slide("分工与下一步", "会议结束前填完，没有负责人的事项视为未决", section="六、决策与分工",
    notes="每一行都必须有人名和日期。没有人名的行，会后一周内由主持人追问。")
table(s, 0.6, 1.85, [4.7, 2.0, 2.0, 3.4], [
    ["事项", "负责人", "截止时间", "产出 / 检查方式"],
    ["完成现状盘点表（第 4、7 页）", "待填", "待填", "待填"],
    ["试点场景的详细方案与基线指标", "待填", "待填", "待填"],
    ["补齐测试环境 MCP", "待填", "待填", "待填"],
    ["能力检查增加调用型验证", "待填", "待填", "待填"],
    ["第二位维护者独立新增一项能力", "待填", "待填", "待填"],
    ["规范条款定稿与发布", "待填", "待填", "待填"]], 14, 13, 0.62)

# 18 附录
s = new_slide("附录：当前的团队能力清单", "来自 Agent Workbench 0.9.35，共 10 项", section="附录",
    notes="供查阅。绑定仓库的能力只在对应项目显示为适用，其他项目显示无需接入。")
table(s, 0.6, 1.75, [3.4, 1.2, 1.2, 2.2, 4.1], [
    ["能力", "类型", "版本", "范围", "作用"],
    ["Agent Workbench 本机接入", "规则", "1.2.0", "通用", "写入入口并公开能力索引"],
    ["可移植的路径", "规则", "2.0.0", "通用", "仓库文档只用相对路径"],
    ["使用 OpenSpec 进行规范驱动开发", "规则", "2.1.0", "WTC", "团队基线 2.2.0，仓库迁移到全局基线"],
    ["归档前同步规范", "规则", "2.0.0", "WTC", "归档前先同步增量规范"],
    ["WTC 提交与推送", "Skill", "3.0.0", "WTC", "两批次提交推送，自带脚本与规则"],
    ["飞书缺陷 Agent", "Skill", "2.0.1", "WTC", "接通飞书项目缺陷与代码工程"],
    ["WTC Agent 建号", "Skill", "1.0.0", "WTC", "在测试环境建号并造高等级账号"],
    ["CV 测试一服 MCP", "MCP", "2.0.0", "WTC", "管理测试环境数据与活动"],
    ["飞书文档", "Tool", "4.0.0", "通用", "官方 lark-cli 与官方 Skills"],
    ["Google Drive", "Tool", "3.0.0", "通用", "官方 gws 与官方 Skills"]], 12, 12, 0.45)

prs.save("AI-Agent-研讨会.pptx")
print("slides:", len(prs.slides))