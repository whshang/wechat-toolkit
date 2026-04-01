# 朋友圈 HTML 报告制作规范

## 设计标准

朋友圈报告是用户的「社交情报仪表盘」，目标是让用户在 3 分钟内掌握朋友圈的核心动态。设计标准对标专业数据产品，不是简单的列表堆砌。

## 视觉规范

### 配色方案（暗色主题）

```css
:root {
  --bg: #0f0f13;           /* 页面背景 */
  --card: #1a1a24;         /* 卡片背景 */
  --card-hover: #22222e;   /* 卡片悬停 */
  --border: #2a2a3a;       /* 边框 */
  --text: #e4e4ed;         /* 主文字 */
  --text-secondary: #9090a8; /* 次文字 */
  --accent: #6c5ce7;       /* 主强调色（紫） */
  --accent-light: #a29bfe; /* 浅紫 */
  --green: #00b894;
  --orange: #fdcb6e;
  --red: #e17055;
  --blue: #74b9ff;
  --pink: #fd79a8;
  --teal: #81ecec;
}
```

### 头像生成规则

每个发布者用首字+渐变色圆形作为头像：

```html
<div class="avatar" style="background:linear-gradient(135deg,#6c5ce7,#a29bfe);">韦</div>
```

颜色分配建议：
- AI/科技类人物 → 紫色系 `#6c5ce7,#a29bfe`
- 创业/商业 → 橙色系 `#fdcb6e,#f39c12`
- 本地生活 → 绿色系 `#00b894,#55efc4`
- 文化/教育 → 蓝色系 `#74b9ff,#0984e3`
- 活动/婚庆 → 粉色系 `#fd79a8,#e84393`

### 标签体系

```html
<span class="card-tag tag-hot">🔥 高关注</span>   /* 红色 - 必看 */
<span class="card-tag tag-ai">AI 工具</span>       /* 紫色 - AI相关 */
<span class="card-tag tag-local">南阳</span>        /* 绿色 - 本地 */
<span class="card-tag tag-biz">出海</span>          /* 橙色 - 商业 */
<span class="card-tag tag-action">可交流</span>     /* 粉色 - 行动项 */
```

### 洞察分析框

每条重要动态下方必须有洞察框：

```html
<div class="insight-box">
  <strong>💡 洞察：</strong>分析内容...
</div>
```

洞察框内容要回答：
1. **为什么值得关注** — 跟用户（实体创业者+AI探索者）有什么关联
2. **具体启发** — 用户可以从中学到什么、可以怎么行动
3. **关联信息** — 跟朋友圈中其他动态或用户已知信息的联系

## 内容详细度要求

### 动态卡片必须包含的元素

| 元素 | 必须？ | 说明 |
|------|--------|------|
| 发布者名称 | 是 | 来自 nickname 或 contacts |
| 发布时间 | 是 | 格式 "3月20日 15:39" |
| 完整文案 | 是 | 不截断，除非超过500字才考虑折叠 |
| 媒体标签 | 有则显示 | 如 "🖼️ 图片 x3"、"🎬 视频 29秒" |
| 位置信息 | 有则显示 | 📍 南阳市 · 某某地方 |
| 互动信息 | 有则显示 | 点赞人、评论内容 |
| 内容标签 | 是 | 至少1个分类标签 |
| 洞察分析 | 重要动态 | 非广告非无关的动态都应有分析 |

### 板块分类标准

根据用户身份（实体行业创业者 + AI 探索者），推荐的板块：

1. **AI / 科技动态** — AI 工具、模型更新、技术趋势、开发者生态
2. **创业 / 商业洞察** — 商业案例、创业心态、市场趋势、融资动态
3. **南阳本地** — 同城活动、培训动态、文旅、房产、政府项目
4. **行业人脉** — 活动策划、婚庆、美陈等实体行业圈动态
5. **生活 / 文化** — 有思考深度的生活类、文化类、趣事

板块数量灵活（3-8个），根据实际数据分布调整。不要强凑空板块。

### 广告判定细则

**确认广告（过滤）**：
- 无文案 + 无互动 + 昵称明显营销（含电话号码、"国补找我"等）
- 多人同时段同一文案（企业统一群发）
- 纯产品图无任何文字说明

**不是广告（保留）**：
- 营销人员发的有个人观点的内容（如地产策划分析市场走势）
- 活动推广但包含有价值信息（如课程内容、活动详情）
- 有互动（点赞/评论）的内容，说明有人关注

## 行动建议规范

每份报告末尾必须有 3-6 条行动建议：

```html
<div class="action-item">
  <div class="action-num">1</div>
  <div class="action-text">
    <strong>具体行动</strong>，原因说明。
    <span class="action-priority priority-high">高优先</span>
  </div>
</div>
```

好的行动建议特征：
- **具体** — "去看袋鼠帝的帖子并私聊交流"而非"关注AI动态"
- **有理由** — 为什么要这么做
- **分优先级** — 高优先（今天就做）、中优先（这周做）

## 下载功能实现清单

每个 HTML 报告必须包含：

1. `<head>` 中引入 html2canvas CDN
2. `<style>` 中包含 `.download-bar` 和 `.dl-btn` 样式
3. `<style>` 中包含 `@keyframes fadeUp` 和 `.animate-in` 动画
4. `<style>` 中包含 `@media print` 隐藏下载栏
5. Hero 区关键元素加 `animate-in` class
6. `</body>` 前放置下载栏 HTML
7. `downloadImage()` 函数包含完整的 `#capture-fix` 逻辑
8. `downloadHTML()` 函数
9. `backgroundColor` 设为 `'#0f0f13'` 匹配暗色主题
10. container `padding-bottom` 至少 100px 防止下载栏遮挡内容

## 输出规范

- 文件名：`moments-report-{YYYY-MM-DD}.html`
- 保存位置：`~/Downloads/`
- 生成后自动打开：`open ~/Downloads/moments-report-{date}.html`
- 长图文件名：`朋友圈情报日报-{YYYY-MM-DD}.png`
