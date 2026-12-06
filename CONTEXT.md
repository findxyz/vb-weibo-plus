# vb-weibo-plus

A single-user, locally-run tool that connects one Weibo account to a shared web frontend. The operator signs in by scanning a QR code and chooses a Java or Rust backend. Both expose the same browser interfaces and support the same local data formats.

## Language

**Credential**:
The four cookies (SUB/SUBP/SSOLoginState/ALF) obtained from QR login. SUB/SUBP are the unique login tokens; SSOLoginState and ALF are timestamps obtained at QR login.
_Avoid_: cookie, token, session

**Blogger Blog**:
A blogger's Weibo post list identified by uid, fetched via incremental pagination (since_id) or time-range (starttime/endtime).
_Avoid_: mymblog, statuses

**Long Text**:
The full content of a Blogger Blog entry whose isLongText is true, fetched separately by the post's numeric id.
_Avoid_: longtextContent

**Post Like**:
The current Weibo account's like on a Blogger Blog entry, which can be removed from the same account. Liking a repost applies to the repost itself, independently of the original entry it contains.
_Avoid_: local favorite, Group Message attitude

**Group Message**:
A message in a Weibo group chat identified by gid, paginated by max_mid (oldest-first). Types include text, image, video, link share, animated emoji.
_Avoid_: query_messages

**Historical Browse**:
An independently navigated, read-only view of locally captured Group Messages. It neither follows nor affects the current conversation view.
_Avoid_: live history, synchronized history

**Media Proxy**:
Media bytes fetched on demand through controlled local proxy endpoints while the Weibo API and current Credential are available. List queries remain local-only and return relative proxy URLs; media bytes are streamed separately, are not archived, and are not guaranteed to be available offline.
_Avoid_: media enrichment, offline media, media archive, media cache

**Captured Content**:
The first persisted version of a Blogger Blog entry or Group Message. Fetching the same remote identifier again does not overwrite its content, while Blogger and group metadata may be refreshed.
_Avoid_: latest state, synchronized copy, revision history

**Background Capture**:
The automatic process that pulls new Weibo content into the local database without being manually refreshed from the browser UI. It can be triggered by a schedule or by a Weibo push event; for **Group Messages**, participation is opt-in per group.
_Avoid_: page refresh, UI sync, polling

**Historical Capture**:
A remote pull of earlier Group Messages into the local database, initiated from the Historical Browse UI and bounded by a caller-supplied time point. Unlike Background Capture it goes backwards from the locally captured boundary, and unlike View Refresh it writes to the store.
_Avoid_: backfill sync, history sync, UI pull

**View Refresh**:
Re-reading local data so the browser UI reflects newly captured content. It never calls Weibo or starts Background Capture.
_Avoid_: sync, capture, remote refresh

**Catch-up**:
A View Refresh performed when the chat page becomes visible again after being away: fetching the Group Messages between the last read message boundary and the newest captured ones, so no gap remains between what was read and what was captured. It neither calls Weibo nor writes to the store.
_Avoid_: 回来补拉, backfill sync, catch-up sync

**Media Send**:
Posting an image or video into a Weibo group chat by orchestrating Weibo's multi-step upload (init -> upload -> send_message). Unlike Media Proxy which is read-only download, Media Send uploads local bytes upstream to Weibo using the current Credential.
_Avoid_: media upload, file send, media post

**Analysis**:
An AI-generated analysis of locally captured Group Messages for one group on a specific date, driven by a user-supplied prompt. The prompt, result (Markdown), message count, and timestamp are persisted for later retrieval.
_Avoid_: chat summary, AI report, message analysis

**Group QA**:
Multi-turn conversational AI Q&A over locally captured **Group Messages** of a single group, retrieving context on demand for a user's question rather than producing a single-date **Analysis**.
_Avoid_: Phoenix QA, chat copilot, bot

**QA Agent**:
A local AI agent configuration that executes **Group QA**, specifying its provider, executable command, optional proxy, and default model or reasoning effort.
_Avoid_: ACP client, runner, bot profile

**QA Session**:
A persisted **Group QA** history scoped to one group and one **QA Agent**, storing its external continuity identifier and its ordered **QA Turns**.
_Avoid_: thread, conversation, chat room

**QA Turn**:
A single question and streamed answer within a **QA Session**, tracked as running, done, stopped, or failed.
_Avoid_: message, round, prompt run
