# vb-weibo-plus

A single-user, locally run tool that connects one Weibo account to a shared web frontend. The operator signs in by scanning a QR code and runs either the Java or the Rust backend. Both expose the same browser interfaces and use the same local data formats.

## Language

**Credential**:
The login cookies obtained from QR login and persisted in `.weibo_cookie.txt`: the four core `.weibo.com` tokens (`SUB` and `SUBP` as login tokens, `SSOLoginState` as login timestamp, `ALF` as expiry timestamp) plus multi-domain Sina/Weibo SSO cookies (including `ALC` on `login.sina.com.cn`, `SUB`/`SUBP` on `.sina.com.cn`, and `WBPSESS` with expiry metadata) used for sandboxed HTTP renewal; legacy plain-text four-field files remain readable.
_Avoid_: cookie, token, session

**Blogger Blog**:
A blogger's Weibo post list identified by uid, fetched either by incremental pagination (since_id) or by time range (starttime/endtime).
_Avoid_: mymblog, statuses

**Long Text**:
The full content of a Blogger Blog entry whose isLongText is true, fetched separately by the entry's numeric id.
_Avoid_: longtextContent

**Post Like**:
The current Weibo account's like on a Blogger Blog entry, which the same account can remove. Liking a repost applies to the repost itself, independently of the original entry it contains.
_Avoid_: local favorite, Group Message attitude

**Post Comment**:
A first-level comment on a Blogger Blog entry, or a reply nested under one, fetched on demand while browsing. The current Weibo account can like or unlike it. Post Comments are never written to the local store.
_Avoid_: comment archive

**Group Message**:
A message in a Weibo group chat identified by gid, paginated backwards by max_mid; each page is ordered oldest first. Types include text, image, video, link share and animated emoji.
_Avoid_: query_messages

**Message Attitude**:
A reaction (such as good or 鼓掌) that the current Weibo account adds to or removes from a Group Message. One message can carry several different attitudes. Attitudes are read and written online and never change Captured Content.
_Avoid_: like, Post Like

**Historical Browse**:
An independently navigated, read-only view of locally captured Group Messages. It neither follows nor affects the current conversation view.
_Avoid_: live history, synchronized history

**Media Proxy**:
Media bytes fetched on demand through controlled local proxy endpoints, available only while the Weibo API and the current Credential are usable. List queries stay local and return relative proxy URLs; media bytes are streamed separately, never archived, and not guaranteed offline.
_Avoid_: media enrichment, offline media, media archive, media cache

**Captured Content**:
The first persisted version of a Blogger Blog entry or Group Message. Fetching the same remote identifier again does not overwrite it, although blogger and group metadata may be refreshed.
_Avoid_: latest state, synchronized copy, revision history

**Background Capture**:
The automatic process that pulls new Weibo content into the local store without a manual refresh from the browser. It is triggered by a schedule or by a Weibo push event; for Group Messages, it is opt-in per group.
_Avoid_: page refresh, UI sync, polling

**Historical Capture**:
A remote pull of earlier Group Messages into the local store, started from the Historical Browse UI and bounded by a caller-supplied time point. Unlike Background Capture it goes backwards from the locally captured boundary; unlike View Refresh it writes to the store.
_Avoid_: backfill sync, history sync, UI pull

**View Refresh**:
Re-reading local data so the browser UI shows newly captured content. It never calls Weibo or starts Background Capture.
_Avoid_: sync, capture, remote refresh

**Catch-up**:
A View Refresh run when the chat page becomes visible again: it loads the Group Messages between the last read boundary and the newest captured ones, so no gap remains. It neither calls Weibo nor writes to the store.
_Avoid_: 回来补拉, backfill sync, catch-up sync

**Media Send**:
Posting an image or video into a Weibo group chat through Weibo's multi-step upload (init -> upload -> send_message) with the current Credential. Unlike the read-only Media Proxy, it uploads local bytes to Weibo.
_Avoid_: media upload, file send, media post

**Analysis**:
An AI-generated analysis of one group's locally captured Group Messages on a specific date, driven by a user-supplied prompt. The prompt, the Markdown result, the message count and the timestamp are persisted for later retrieval.
_Avoid_: chat summary, AI report, message analysis

**Group QA**:
Multi-turn conversational Q&A over one group's locally captured Group Messages. It retrieves context on demand for each question instead of producing a single-date Analysis.
_Avoid_: Phoenix QA, chat copilot, bot

**QA Agent**:
A local AI agent configuration that executes Group QA: provider, executable command, optional proxy, and default model or reasoning effort.
_Avoid_: ACP client, runner, bot profile

**QA Session**:
A persisted Group QA history scoped to one group and one QA Agent, holding the agent's external continuity identifier and its ordered QA Turns.
_Avoid_: thread, conversation, chat room

**QA Turn**:
One question and its streamed answer within a QA Session, tracked as running, done, stopped or failed.
_Avoid_: message, round, prompt run
