# 压缩空气与空压机分析功能入门指南
# Compressed Air & Compressor Analysis — Beginner's Guide

> **适用读者 / Audience**：刚接触压缩空气行业与本软件的新同事（销售、技术支持、现场审计工程师、产品与市场人员）及客户。无需任何编程背景。
>
> **快速跳转 / Jump to**：[中文版指南](#中文版指南) | [English Guide](#english-guide)

---

# 中文版指南

## 1. 行业背景：为什么压缩空气分析对工厂客户极其重要？

在现代制造业（汽车、电子、食品饮料、化工、纺织、医药等）中，压缩空气被称为工业界**“第四大能源”**（与电、水、天然气并列），广泛用于驱动气缸、气动工具、吹扫、喷涂、包装与仪表控制。

然而，很多工厂管理者并不清楚压缩空气背后隐藏的**惊人成本结构**：

```mermaid
flowchart LR
    A["空压机 10 年全生命周期总成本"] --> B["设备采购成本 ~15%"]
    A --> C["维护保养成本 ~10%"]
    A --> D["电力消耗成本 ~75% ⚡"]
```

1. **压缩空气是工厂里最“贵”的二次能源**：空压机消耗的电能中，只有约 **10%–15%** 最终转化成了有效气动能，其余绝大部分都变成了废热。在许多制造工厂，空压站一家就占到全厂总电费的 **10%–30%**。
2. **客户最容易忽视的三大“隐形漏钱黑洞”**：
   - **管道与接头泄漏（Leakage）**：压缩空气无色无味，漏气不像漏水那样看得见。行业统计显示，典型工厂有 **20%–35%** 的压缩空气都在白白漏掉——哪怕夜间或周末停产，空压机仍在空转补漏。
   - **工频机频繁卸载（Unload Waste）**：传统工频（定频）空压机在用气量不足时会切入“卸载（空转）”状态——此时 **完全不产气**，但电机依然消耗满载功率的 **30%–45%**。
   - **压力偏高与多机搭配失衡**：供气压力每多打 `1 bar`，空压机电耗约增加 **7%**；如果多台空压机联控不合理（例如该用变频机调峰，却让大功率工频机频繁加卸载），整站能效会明显变差。

### 这套分析功能能帮客户解决什么问题？
现场审计人员只需用记录仪（电流钳、功率计、流量计、压力与露点传感器）在空压站连续测量几天到 1 周，把记录文件导入本软件，几分钟就能产出一份**数据详实的节能审计报告（PDF）**：
- **摸清家底**：算清当前每年花掉多少电费、产了多少气、排放多少吨 CO₂；
- **量化漏气损失**：把看不见的泄漏折算成“每年白烧掉多少钱”，帮客户快速审批抓漏预算（通常几个月即可回本）；
- **定位低效设备**：看清哪台空压机卸载时间过长、启停过于频繁，用数据支撑“更换变频机（VFD）”或“优化联控策略”的投资回报（ROI）；
- **评估整站真实能效**：给出行业通用的**比功率（kWh/m³）**，为节能改造前后的效果验收提供客观依据。

---

## 2. 零基础核心术语白话词典

| 术语 | 英文 | 通俗解释与行业参考 |
|---|---|---|
| **工频空压机** | Load / Unload (Fixed Speed) | 电机转速固定，运行只有三种状态：**满载**（全速产气）、**卸载**（空转不产气，但耗满载电量的 30%–45%）、**停机/空载**（电机停转）。通过设定“加载阈值”和“停机阈值”从电流或功率曲线上区分这三种状态。 |
| **变频空压机** | Variable Frequency Drive (VFD) | 电机能随用气量变化平滑调速，用电和产气基本成正比，在负荷波动大的工厂非常省电。通过 **8 点功率-产气曲线**把实时电流/功率换算成产气量。 |
| **产气量 / 流量** | Air Delivery / Flow Rate | 单位时间产出的压缩空气体积，常用单位：`m³/h`、`m³/min`、`l/min`、`l/s`、`cfm`（立方英尺/分钟）。 |
| **总产气量 / 总用气量** | Total Air Delivery | 测量期间累计产出或消耗的空气总体积，常用单位：`m³`、`l`、`cf`。 |
| **比功率** | Specific Power (`kWh/m³`) | **衡量空压站省不省电的黄金指标**（每产出 `1 m³` 压缩空气需要耗多少度电）。7–8 bar 工业系统经验参考：**`0.09–0.11 kWh/m³` 为优秀**，`0.11–0.13` 正常，`> 0.14` 通常意味着存在明显浪费或设备老化。 |
| **功率因数** | $\cos\varphi$ (Cos Phi) | 交流电中“真正做功的有功功率”占总视在功率的比例。当现场只夹了电流钳（`A`）未装功率计（`kW`）时，需要它来把电流换算成电耗（满载通常约 `0.86`，卸载下降到约 `0.50`）。 |
| **泄漏基线** | Leakage Baseline / Threshold | 通常在工厂**完全停产（如深夜或周日凌晨）**看到的最低持续流量——此时生产设备都已关闭，仍在流动的空气几乎全是系统泄漏。若未设定基线（为 `0`），报表所有泄漏项统一显示 `---`。 |
| **1 年推算** | 1-Year Projection | 现场一般只测几天到 1 周，软件按客户设定的“年运行小时数”（默认 `8760 h`）等比例推算全年电费、产气量、启停次数、泄漏成本与碳排放，方便做年度预算。 |
| **压力与露点** | Pressure (`bar`) & Dew Point (`°C td`) | 压力过低会导致产线气缸无力，过高则白白多耗电；露点反映压缩空气的干燥程度（露点过高说明干燥机异常，容易造成管网生锈和精密阀件损坏）。 |

---

## 3. 核心计算公式说明

为了方便现场审计人员向客户解释报表中的每一个数字，以下是软件内置的核心计算逻辑：

### 3.1 电能消耗（kWh）
- **有功率通道（`kW`）时（最精准）**：
  $$\text{单点电耗 (kWh)} = P_{\text{kW}} \times \frac{\Delta t_{\text{秒}}}{3600}$$
- **只有电流通道（`A`）时（三相电推算）**：
  $$\text{单点电耗 (kWh)} = \frac{\sqrt{3} \times U_{\text{电压(V)}} \times I_{\text{电流(A)}} \times \cos\varphi}{1000} \times \frac{\Delta t_{\text{秒}}}{3600}$$
  > 工频机在满载与卸载电流之间自动按线性插值计算 $\cos\varphi$；变频机使用设定的 VFD $\cos\varphi$（默认 `0.90`）。

### 3.2 电费计算（支持单一电价 & 峰谷分时电价）
- **单一电价**：$\text{总电费} = \text{总电耗 (kWh)} \times \text{单价}$
- **峰谷分时电价**：软件逐点读取采样时间所属小时，自动匹配时段 1（峰电）或时段 2（谷电）单价并累加：
  $$\text{总电费} = \sum \big(\text{单点电耗}_i \times \text{该时刻对应电价}_i\big)$$

### 3.3 产气量与总体积（`m³`）
- **工频机（未单独绑流量计时）**：满载状态下按铭牌满载产气量计，卸载和停机状态产气量为 `0`。
- **变频机（未单独绑流量计时）**：根据实时功率（或换算电流）在 **4 组曲线节点（Min → P2 → P3 → Max）** 间分段线性插值得到瞬时流量（`m³/min`），再按时间积分换算为 `m³`（`1 m³/min × 1 小时 = 60 m³`）。
- **已绑定单机流量计或系统总流量计时**：直接对实测流量按时间积分，并自动按目标单位（`m³/h`、`m³/min`、`l/min`、`l/s`、`cfm`）换算。
- **平均流量**：$\text{平均流量} = \frac{\text{测量期内所有有效采样点的流量之和}}{\text{有效采样点总数}}$（包含卸载与停机时段，真实反映整个周期的平均用气水平）。

### 3.4 比功率与单位用气成本
- **比功率（Specific Power）**：
  $$\text{比功率 (kWh/m³)} = \frac{\text{总电耗 (kWh)}}{\text{总产气量 (m³)}}$$
- **单位气量成本**：
  $$\text{每 m³ 成本} = \frac{\text{总电费}}{\text{总产气量 (m³)}}$$
- **CO₂ 碳排放**：
  $$\text{CO}_2 \text{ 排放 (kg)} = \text{总电耗 (kWh)} \times \text{碳排放系数 (默认 0.55 kg/kWh)}$$

### 3.5 泄漏量、泄漏率与泄漏成本
仅当用户设定 `泄漏阈值流量 > 0` 时计算（否则显示 `---`）：
- **周期总泄漏量**：$\text{总泄漏量} = \text{泄漏阈值流量} \times \text{有效记录时长 (h)} \times \text{小时换算系数}$
- **泄漏率**：$\text{泄漏率} = \frac{\text{总泄漏量}}{\text{总产气量}} \times 100\%$
- **泄漏成本**：$\text{泄漏成本} = \text{总泄漏量} \times \text{每单位体积成本}$

### 3.6 一年推算（1-Year Projection）
$$\text{年放大系数} = \frac{\text{年运行小时数 (默认 8760 h)}}{\text{有效记录时长 (h)}}$$
全年的电耗、电费、总产气量、启停次数、加卸载循环数、泄漏量、泄漏成本及 CO₂ 排放均等于测量期数值乘以该年放大系数。

---

## 4. 三种分析模式与标准使用流程

```mermaid
flowchart TD
    S["1. 打开现场记录文件 (.csd / .csv / .stdb)"] --> Q{"现场装了哪些传感器？"}
    Q -->|"只有流量计"| M1["模式 1：流量分析 (Flow Analyses)"]
    Q -->|"只有电流/功率表"| M2["模式 2：空压机分析 (Compressor Analyses)"]
    Q -->|"既有空压机电表，又有主管道总流量计"| M3["模式 3：系统分析 (System Analyses)"]

    M1 --> A1["勾选流量通道 → 设定单位气价与泄漏基线 → 运行分析"]
    M2 --> A2["配置空压机阈值/曲线 → 设定电价与电压 → 运行分析"]
    M3 --> A3["选择主系统流量通道 + 配置空压机 → 运行分析"]

    A1 & A2 & A3 --> V["在图表视图中标定泄漏基线 / 查看堆叠、持续流量与周期对比"]
    V --> P["切换精简或完整 CAA 明细 → 导出 A4 横向 PDF 审计报告"]
```

### 重点理解：系统分析中的 `y (x)` 对比表
当现场**同时有主管道总流量计和空压机电表**时，强烈推荐使用**系统分析模式**。报表会并排展示 **`y (x)`**：
- **`y`** = 主管道流量传感器**实测值**（实际送往车间的真实用气量）；
- **`(x)`** = 所有选中空压机的**理论推算总和**；
- **`Δ%`** = 两者的偏差百分比。如果 `(x)` 明显大于 `y`，说明空压机铭牌产气量虚标、机头磨损效率下降，或者站房内部（如吸干机再生耗气、储气罐前管路）存在严重漏损。

### 现场审计推荐操作步骤（5 步上手）
1. **打开文件并确认分析类型**：纯流量文件会自动进入“流量分析”；带电参数的文件可按需选择“空压机分析”或“系统分析”。
2. **配置空压机参数**：点击侧边栏“配置空压机”：
   - 工频机建议点 **“在曲线上拾取阈值”**，看着真实电流/功率波形直接拖拽绿线（满载）和红线（停机），直观又准确；
   - 变频机选好电机功率与系统压力预设，若有厂家实测曲线可直接修改 8 个曲线点；
   - 多台同型号空压机可直接用顶部的 **“复制配置至”** 一键同步。
3. **设置电价与时间段**：可按需开启 **峰谷分时电价**，并可截取特定工作日或整周时间段。
4. **标定泄漏基线与深度图形分析**：点击泄漏阈值下方的 **“在图表视图中标定”**，在波形图上找到夜间/停产低谷，上下拖拽红色基线即自动回写数值；还可在图表视图工具栏切换查看 **堆叠流量**、**持续流量曲线（Load Duration）**、**按天/按周叠加对比** 或 **A/kW → 流量** 换算曲线。
5. **切换明细深度并导出 PDF**：在报表右上角可切换 **精简视图**（适合管理层快速浏览）或 **完整 CAA 明细**（适合专业审计留档），点击 **导出 PDF** 即可生成清晰的多页 A4 横向报告（通道很多时会自动按列分块分页，不会截断）。

---

<br/>

# English Guide

## 1. Industry Background: Why Compressed Air Analysis Matters to Customers

In modern factories (automotive, electronics, food & beverage, chemicals, textiles, pharmaceuticals), compressed air is known as the **"fourth utility"** alongside electricity, water, and natural gas. It drives pneumatic cylinders, air tools, blow-off nozzles, spray systems, packaging lines, and control instruments.

Yet most plant managers do not realize how expensive compressed air truly is:

```mermaid
flowchart LR
    A["10-Year Total Cost of Ownership"] --> B["Equipment Purchase ~15%"]
    A --> C["Maintenance ~10%"]
    A --> D["Electricity Cost ~75% ⚡"]
```

1. **The Most Expensive Plant Utility**: Only **10%–15%** of the electrical energy going into a compressor becomes usable pneumatic work; the rest is rejected as waste heat. In many factories, the compressor room alone accounts for **10%–30%** of the entire plant's electricity bill.
2. **Three Hidden Money Drains**:
   - **Air Leaks (Leakage)**: Because air is invisible and odorless, leaks go unnoticed. Typical industrial facilities lose **20%–35%** of their generated air to leaks—even on nights and weekends when production is shut down.
   - **Unload / Idle Waste**: A fixed-speed (Load/Unload) compressor running unloaded produces **zero air**, yet still consumes **30%–45%** of its full-load electrical power.
   - **Over-Pressurization & Poor Sequencing**: Every extra `1 bar` of system pressure adds roughly **7%** to energy consumption. Poorly coordinated multi-compressor stations suffer high specific power and excessive mechanical wear.

### What Value Does This Feature Deliver to Customers?
After recording a few days to a week of data in the compressor room with SUTO data loggers (current clamps, power meters, flow meters, pressure & dew-point sensors), an auditor loads the file and generates a **clear, quantified PDF energy audit report** in minutes:
- **Baseline Visibility**: Quantifies exact annual electricity spend, air production, and CO₂ emissions.
- **Monetized Leak Loss**: Turns invisible leaks into an exact annual cost figure—making it easy for customers to justify leak-repair projects (often paying back in months).
- **Inefficiency Pinpointing**: Highlights excessive unload hours and frequent cycling per compressor, providing hard ROI evidence for VFD upgrades or sequencer optimization.
- **True Plant Efficiency Benchmark**: Measures **Specific Power (`kWh/m³`)** so customers can verify real energy savings before and after retrofits.

---

## 2. Plain-English Glossary for Beginners

| Term | Plain-English Meaning & Industry Benchmark |
|---|---|
| **Load / Unload (Fixed-Speed) Compressor** | Runs at constant motor speed with three states: **Full Load** (producing rated air), **Unload** (idling, zero air output, still drawing 30%–45% power), and **No Load / Stop** (motor off). Classified via Full-Load and Stop thresholds on the electrical curve. |
| **Variable Frequency Drive (VFD) Compressor** | Smoothly varies motor speed to match air demand, saving substantial energy under fluctuating loads. Real-time flow is interpolated from electrical input using an **8-point Power-vs-Air-Delivery curve**. |
| **Air Delivery / Flow Rate** | Volume of standard air produced per unit time (`m³/h`, `m³/min`, `l/min`, `l/s`, `cfm`). |
| **Total Air Delivery** | Cumulative air volume generated or consumed over the measurement period (`m³`, `l`, `cf`). |
| **Specific Power (`kWh/m³`)** | **The gold-standard efficiency KPI** (electrical energy required to produce `1 m³` of compressed air). For a typical 7–8 bar system: **`0.09–0.11 kWh/m³` is excellent**, `0.11–0.13` is normal, and `> 0.14` indicates significant waste or aging equipment. |
| **Power Factor ($\cos\varphi$)** | Ratio of real power to apparent power in AC circuits. Required when only a current clamp (`A`) is used without a power meter (`kW`); typically `~0.86` at full load and `~0.50` unloaded. |
| **Leakage Baseline / Threshold** | The steady minimum flow seen during **non-production hours** (e.g., Sunday at 03:00 AM) when all production equipment is off—virtually all remaining flow is system leakage. When left at `0`, all leakage cells display `---`. |
| **1-Year Projection** | Scales the short measurement window (e.g., 7 days) up to annual operating hours (default `8,760 h/yr`) to forecast yearly cost, air volume, starts, cycles, leakage loss, and CO₂. |
| **Pressure (`bar`) & Dew Point (`°C td`)** | Low pressure starves pneumatic tools while excess pressure wastes electricity; dew point measures air dryness (high dew point warns of dryer failure and downstream corrosion). |

---

## 3. Core Calculation Formulas

To help field auditors explain every number on the report to customers, here are the core formulas used:

### 3.1 Electrical Energy Consumption (`kWh`)
- **With an Active Power (`kW`) channel (most accurate)**:
  $$\text{Sample Energy (kWh)} = P_{\text{kW}} \times \frac{\Delta t_{\text{sec}}}{3600}$$
- **With a Current (`A`) channel only (3-phase estimate)**:
  $$\text{Sample Energy (kWh)} = \frac{\sqrt{3} \times U_{\text{V}} \times I_{\text{A}} \times \cos\varphi}{1000} \times \frac{\Delta t_{\text{sec}}}{3600}$$
  > For fixed-speed compressors, $\cos\varphi$ is linearly interpolated between Full-Load and Unload current; for VFD compressors, the configured VFD $\cos\varphi$ (default `0.90`) is applied.

### 3.2 Electricity Cost (Flat Rate & Peak / Off-Peak Tariff)
- **Flat Rate**: $\text{Total Cost} = \text{Total Energy (kWh)} \times \text{Rate}$
- **Dual Time-of-Use Tariff**: Each sample is matched by its timestamp hour to Period 1 (Peak) or Period 2 (Off-Peak), supporting overnight windows (e.g., `06:00–20:00` & `20:00–06:00`):
  $$\text{Total Cost} = \sum \big(\text{Sample Energy}_i \times \text{Active Tariff Rate}_i\big)$$

### 3.3 Air Delivery & Total Volume (`m³`)
- **Fixed-Speed (no dedicated flow sensor)**: Full-load samples contribute the rated Full-Load Air Delivery; Unload and Stop samples contribute `0`.
- **VFD (no dedicated flow sensor)**: Instantaneous flow (`m³/min`) is linearly interpolated across the 4-point curve (`Min → P2 → P3 → Max`), then integrated over time (`1 m³/min × 1 hour = 60 m³`).
- **Measured Flow Sensor**: Integrated directly over time and converted cleanly into the selected display unit (`m³/h`, `m³/min`, `l/min`, `l/s`, `cfm`).
- **Average Flow**: $\text{Average Flow} = \frac{\sum \text{Flow of all valid samples}}{\text{Total valid samples}}$ (includes unload/stop time, reflecting true period-wide average demand).

### 3.4 Specific Power, Unit Air Cost & CO₂
- **Specific Power**:
  $$\text{Specific Power (kWh/m³)} = \frac{\text{Total Energy (kWh)}}{\text{Total Air Delivery (m³)}}$$
- **Air Unit Cost**:
  $$\text{Cost per m³} = \frac{\text{Total Cost}}{\text{Total Air Delivery (m³)}}$$
- **CO₂ Emissions**:
  $$\text{CO}_2 \text{ (kg)} = \text{Total Energy (kWh)} \times \text{Emission Factor (default 0.55 kg/kWh)}$$

### 3.5 Leakage Volume, Rate & Cost
Calculated only when `Leak Threshold Flow > 0` (otherwise displayed as `---`):
- **Total Leakage**: $\text{Total Leakage} = \text{Leak Threshold Flow} \times \text{Valid Hours} \times \text{Hourly Unit Factor}$
- **Leakage Rate**: $\text{Leakage Rate} = \frac{\text{Total Leakage}}{\text{Total Air Delivery}} \times 100\%$
- **Leakage Cost**: $\text{Leakage Cost} = \text{Total Leakage} \times \text{Cost per Volume Unit}$

### 3.6 One-Year Projection
$$\text{Annual Scale Factor} = \frac{\text{Working Hours per Year (default 8760 h)}}{\text{Valid Record Hours}}$$
Annualized energy, cost, air delivery, starts, load/unload cycles, leakage volume, leakage cost, and CO₂ emissions are each multiplied by this factor.

---

## 4. Three Analysis Modes & Step-by-Step Audit Workflow

```mermaid
flowchart TD
    S["1. Open Recording File (.csd / .csv / .stdb)"] --> Q{"Which sensors were recorded?"}
    Q -->|"Flow meters only"| M1["Mode 1: Flow Analyses"]
    Q -->|"Current / Power meters only"| M2["Mode 2: Compressor Analyses"]
    Q -->|"Both Electrical + Main Header Flow"| M3["Mode 3: System Analyses"]

    M1 --> A1["Select flow channels → Set air unit cost & leak baseline → Run"]
    M2 --> A2["Configure compressor thresholds/VFD curve → Set tariff & voltage → Run"]
    M3 --> A3["Pick main system flow channel + configure compressors → Run"]

    A1 & A2 & A3 --> V["Calibrate leakage baseline in Graphic View & inspect Stack / Sorted / Compare charts"]
    V --> P["Choose Compact or Full CAA Details → Export A4 Landscape PDF Report"]
```

### Understanding `y (x)` Comparison in System Analyses
When a site has **both a main header flow meter and electrical meters on the compressors**, use **System Analyses**. The summary displays **`y (x)`** side by side:
- **`y`** = **Measured** flow from the main header sensor (real air delivered to the plant);
- **`(x)`** = **Calculated sum** of all selected compressors;
- **`Δ%`** = Percentage discrepancy. If `(x)` is significantly higher than `y`, it reveals overstated nameplate ratings, worn compressor elements, or heavy losses inside the compressor room (such as desiccant dryer purge air or pre-header leaks).

### 5-Step Quick Audit Workflow
1. **Open the file & choose the mode**: Flow-only recordings automatically select **Flow Analyses**; recordings with current/power channels allow **Compressor Analyses** or **System Analyses**.
2. **Configure compressors**: Click **Configure Compressors**:
   - For fixed-speed units, click **Pick Thresholds on Graph** to visually drag the green (Full Load) and red (Stop) lines directly on the signal waveform.
   - For VFD units, select a motor power & pressure preset—or edit all 8 curve points to match manufacturer test sheets.
   - Use **Copy Settings To** to duplicate settings across identical compressors in one click.
3. **Set tariff & time period**: Choose flat rate or **Peak / Off-Peak** dual tariff, and optionally narrow the analysis window to specific days.
4. **Calibrate leakage & explore visual tools**: Click **Calibrate in Graphic View** under Leak Threshold to jump directly to the waveform chart and drag the red horizontal leakage baseline onto the off-shift minimum (syncing the value back automatically). Inside the Graphic View analyze toolbar, you can also switch between **Stack Flow**, **Sorted Flow (Load Duration Curve)**, **Compare Data (Daily 24h / Weekly 7d)**, and **A/kW → Flow**—or click **Clear Settings** to return to a pure chart anytime.
5. **Select report detail & export PDF**: Switch between **Compact View** (executive overview) and **Full CAA Details** (complete per-state energy/cost & 1-year audit breakdown), then click **Export PDF** to save a crisp multi-page A4 Landscape report (wide multi-channel tables are automatically split into readable column chunks).
