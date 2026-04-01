# 微信数据库表结构参考

## 数据库分布

```
db_storage/
├── contact/
│   └── contact.db        # 联系人 + 群信息
├── session/
│   └── session.db        # 会话列表
├── message/
│   ├── message_0.db      # 消息（按 hash 分片）
│   ├── message_1.db
│   ├── ...
│   ├── message_N_fts.db  # 全文索引（不直接查询）
│   └── message_N_resource.db  # 资源索引（不直接查询）
├── group/
│   └── group.db          # 群成员
└── fav/
    └── fav.db            # 收藏
```

## contact.db

### contact 表
| 字段 | 类型 | 说明 |
|------|------|------|
| username | TEXT | wxid（wxid_xxx 或 xxx@chatroom） |
| nick_name | TEXT | 昵称 |
| remark | TEXT | 备注名 |
| head_img_url | TEXT | 头像 URL |
| type | INTEGER | 类型（个人/群/公众号） |

**群的识别**：`username LIKE '%@chatroom'`

## session.db

### SessionTable 表
| 字段 | 类型 | 说明 |
|------|------|------|
| username | TEXT | 会话对象 wxid |
| last_timestamp | INTEGER | 最后消息时间（Unix） |
| last_sender_display_name | TEXT | 最后发送人昵称 |
| summary | TEXT | 最后消息摘要 |
| sort_timestamp | INTEGER | 排序用时间戳 |
| is_hidden | INTEGER | 是否隐藏 |

## message_N.db

### Msg_{md5} 表
每个会话有一个表，表名 = `Msg_` + `md5(chatroom_id)`

| 字段 | 类型 | 说明 |
|------|------|------|
| create_time | INTEGER | 发送时间（Unix） |
| message_content | TEXT | 消息内容（含发送人前缀） |
| type | INTEGER | 消息类型 |

**群消息内容格式**：`wxid_xxx:\n实际消息内容`

## group.db

### group_member 表
| 字段 | 类型 | 说明 |
|------|------|------|
| chatroom_id | TEXT | 群 ID |
| member_id | TEXT | 成员 wxid |
| display_name | TEXT | 群内昵称 |
