# Changelog

## 0.16.8

- Removed plugin-owned group directory, preview, send, polling, relay, and group reply writeback paths. Cindy native group chat remains responsible for messages, topics, and @partner sessions.
- Kept legacy group batch records as read-only migration notices. The plugin does not delete, resend, or write them back.
- Removed automatic five-second claim refresh. Status checks remain available through the manual recheck action.
- Preserved task references, draft append with content and attachments, and plain-text drag-and-drop fallback.
