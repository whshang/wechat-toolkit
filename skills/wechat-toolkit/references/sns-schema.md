# 朋友圈数据库表结构

## 数据库位置

```
~/Library/Containers/com.tencent.xinWeChat/Data/Library/Application Support/
  com.tencent.xinWeChat/{version}/{wxid}/Message/sns/sns.db
```

## SnsTimeLine — 朋友圈时间线

| 字段 | 类型 | 说明 |
|------|------|------|
| tid | INTEGER | 时间线 ID（降序即时间降序） |
| user_name | TEXT | 发布者 wxid |
| content | TEXT | XML 格式的完整内容 |
| create_time | INTEGER | 创建时间戳（部分记录有此列） |

### XML content 字段详解

```xml
<TimelineObject>
  <username>wxid_xxx</username>
  <createTime>1710000000</createTime>
  <contentDesc>文案内容</contentDesc>
  <private>0</private>           <!-- 1=仅自己可见 -->
  <isTop>0</isTop>               <!-- 1=置顶 -->

  <location latitude="34.7" longitude="112.4" poiName="某某市"/>

  <ContentObject>
    <type>1</type>               <!-- 1=文字 2=图片 3=链接 15=小视频 28=视频号 6=文件 -->
    <title>链接标题</title>
    <contentUrl>https://...</contentUrl>

    <mediaList>
      <media>
        <type>2</type>           <!-- 2=图片 6=视频 -->
        <url>https://...</url>
        <thumb>https://...</thumb>
        <videoDuration>15</videoDuration>
        <size width="1080" height="1920"/>
      </media>
    </mediaList>

    <finderFeed>                 <!-- 视频号分享 -->
      <nickname>视频号名称</nickname>
      <desc>描述</desc>
    </finderFeed>

    <weappinfo>                  <!-- 小程序分享 -->
      <display_name>小程序名</display_name>
      <appName>小程序名</appName>
      <pagePath>pages/index</pagePath>
    </weappinfo>
  </ContentObject>

  <appInfo>
    <appName>发布来源（如"微信"、"iPhone客户端"）</appName>
  </appInfo>

  <like_user_list>
    <user_comment>
      <username>wxid_xxx</username>
      <nickname>昵称</nickname>
    </user_comment>
  </like_user_list>

  <comment_user_list>
    <user_comment>
      <username>wxid_xxx</username>
      <nickname>昵称</nickname>
      <content>评论内容</content>
      <ref_username>回复对象wxid</ref_username>
      <ref_nickname>回复对象昵称</ref_nickname>
    </user_comment>
  </comment_user_list>

  <LocalExtraInfo>
    <nickname>发布者昵称</nickname>
  </LocalExtraInfo>
</TimelineObject>
```

## SnsMessage_tmp3 — 互动通知

| 字段 | 类型 | 说明 |
|------|------|------|
| create_time | INTEGER | 通知时间戳 |
| type | INTEGER | 1=点赞, 其他=评论 |
| from_nickname | TEXT | 操作者昵称 |
| from_username | TEXT | 操作者 wxid |
| to_nickname | TEXT | 被操作者昵称 |
| content | TEXT | 评论内容（点赞为空） |
| feed_id | TEXT | 关联的动态 ID |

## SnsAdTimeLine — 广告时间线

| 字段 | 类型 | 说明 |
|------|------|------|
| tid | INTEGER | 广告 ID |
| content | TEXT | XML 格式广告内容 |
| create_time | INTEGER | 创建时间 |

> 注：广告数据暂未使用，保留表结构供后续扩展。
