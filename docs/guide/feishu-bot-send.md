# Feishu bot sends

Agent-initiated Feishu messages, sent by the hub through the same Feishu app
that provides web login. The bot never sends silently on behalf of someone
else: every message is attributed, and messages to other people or to groups
must be approved in HAPI first.

## Rules

| Target | Approval | Message shape |
|---|---|---|
| DM to the session owner (`to: "me"`) | Not required | The text, image, or file as written |
| DM to anyone else | Required, one message at a time | The text, image, or file as written |
| Group chat | Required, one message at a time | Text: `<text>` + attribution. Attachment: attribution (plus the caption) as a text message first, then the image/file |

Group sends are refused when the hub cannot resolve a human sender for the
session's namespace, or when that person is not a member of the group. The
member check is strict: if the Feishu member list is truncated or the bot
lacks the member-read scope, the send is refused rather than guessed.

Approvals appear in the session as a normal permission card on every HAPI
client. The card shows the recipient, sender, the exact text, and the file or
image name/size; it only offers one-time "Approve and send" / "Deny" actions.
After sending, the card shows the `message_id` receipt and a receipt message
is appended to the session.

## Hub configuration

The feature reuses the login app's bot identity:

| Variable | Required | Description |
|---|---|---|
| `FEISHU_APP_ID` | yes | Same app as Feishu login |
| `FEISHU_APP_SECRET` | yes | Stays on the hub |
| `FEISHU_OWNER_OPEN_ID` | recommended | Owner fallback for the `default` namespace |
| `FEISHU_SEND_APPROVAL_TTL_SECONDS` | no | Approval lifetime (default `600`) |
| `FEISHU_SEND_MAX_PER_MINUTE` | no | Per-namespace request rate limit (default `30`) |
| `FEISHU_DIRECTORY_SEARCH` | no | Set to `off` to skip the department-tree walk used for name addressing |

Feishu app requirements:

1. Enable the bot capability and publish an app version.
2. Add `im:message:send_as_bot` (send messages) and `im:resource:upload`
   (upload images for inline image messages).
3. Add `im:chat:readonly` and `im:chat.members:read` (group search and the
   sender-in-group check).
4. Add `contact:user.base:readonly` and `contact:user.email:readonly` for
   display-name/email lookup. Directory name lookup additionally needs
   `contact:department.base:readonly`.
5. Make the app available to the people and groups that should be reachable.

Without the group/member scopes, group sends fail closed with a configuration
error. DM sends to an open_id or email continue to work with only
`im:message:send_as_bot`.

## Agent usage

The CLI exposes two MCP tools:

```jsonc
// DM to the owner, no approval
{ "kind": "dm", "to": "me", "text": "Nightly build finished." }

// DM a local file to the owner, no approval
{ "kind": "dm", "to": "me", "file": "/tmp/report.zip" }

// DM an image with a caption; images render inline
{ "kind": "dm", "to": "me", "file": "/tmp/chart.png", "text": "Daily chart" }

// DM to someone else, approval required
{ "kind": "dm", "to": "alice@example.com", "text": "Could you review PR 42?" }

// DM a local file to someone else, approval required
{ "kind": "dm", "to": "alice@example.com", "file": "./report.zip" }

// Group text, approval required; the sender mention is added by the hub
{ "kind": "group", "chat": "Release coordination", "text": "v1.2.3 is live." }

// Group attachment, approval required
{ "kind": "group", "chat": "Release coordination", "file": "./report.zip" }
```

`to` accepts an open_id (`ou_…`), an email, an exact display name, or `me`.
`chat` accepts a chat_id (`oc_…`) or a group name. Ambiguous names are
rejected with the candidate list instead of guessing. `kind` may be omitted
when only `to` (DM) or only `chat` (group) is set. If the MCP call returns
`request_id=…`, the approval is still pending; `feishu_send_status` reports
the final state, and the hub sends automatically once approved.

`file` is a path on the machine running the agent, not on the hub. The CLI
reads it, uploads it through the hub, and the hub uploads it to Feishu before
creating the send request. Any file up to 30 MB works. Images
(png/jpg/jpeg/gif/webp/bmp/tiff/heic) up to 10 MB are uploaded through
`im/v1/images` and sent as inline image messages; larger or unsupported images
fall back to a file attachment. `text` alongside `file` is sent as a caption
message right before the attachment. The approval card shows the file or image
name and size.

Group text must not contain `<at>` tags. Mentions are appended by the hub so a
model cannot mention arbitrary users or `@all`.

## Failure modes

| Error | Meaning |
|---|---|
| `no_sender` | The session's namespace has no Feishu user and `default` has no owner fallback |
| `ambiguous_sender` | A namespace maps to multiple Feishu accounts; set `FEISHU_OWNER_OPEN_ID` |
| `recipient_not_found` / `recipient_ambiguous` | Name lookup failed; use an email or open_id |
| `sender_not_in_chat` | The sender is not a member of the target group |
| `sender_check_unavailable` | Member check failed or was truncated; the send is refused |
| `chat_not_found` / `chat_ambiguous` | Group lookup failed; use a chat_id |
| `rate_limited` | Too many requests, or five pending approvals already exist for the session |
| `invalid_file` | The file is empty, over 30 MB (images over 10 MB fall back to files), or has an invalid name |
| `expired` | Nobody approved before the TTL elapsed; nothing was sent |

## Notes

- The hub keeps the Feishu app secret; the CLI only calls hub routes with its
  namespace-scoped token.
- Group text sends use the text message type and add the mention with
  `<at user_id="…"></at>`; Feishu renders the sender's display name. Group
  attachments send that same mention (plus any caption) as a text message
  first, because file/image messages cannot carry text.
- Images use `im/v1/images` (`image_type=message`) plus `msg_type=image`;
  everything else uses `im/v1/files` plus `msg_type=file`.
- Approval state is in memory in the hub. A hub restart invalidates pending
  approvals; the CLI reports them as expired and never sends them late.
- Name addressing caches profiles from Feishu login and contact lookups. If
  the directory walk is disabled or incomplete, use an email or open_id.
