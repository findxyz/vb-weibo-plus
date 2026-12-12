import { useState } from 'react';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import { XIcon } from 'lucide-react';
import {
  extractReleaseHighlights,
  formatReleaseVersion,
  useReleaseStatus,
} from '../shared/release';

export default function ChatReleaseButton() {
  const [barElement, setBarElement] = useState<HTMLDivElement | null>(null);
  const { currentVersion, status, checking, showDot, refresh, dismiss } = useReleaseStatus();
  const currentLabel = formatReleaseVersion(currentVersion);
  const latestLabel = formatReleaseVersion(status?.latestVersion);
  const highlights = extractReleaseHighlights(status?.notes ?? '');
  const triggerLabel = showDot
    ? `发现新版本 ${latestLabel}`
    : currentLabel
      ? `版本与更新（当前 ${currentLabel}）`
      : '版本与更新';

  return (
    <div ref={setBarElement} className="sidebar-release-bar" aria-label="版本信息">
      <span className="sidebar-release-version">{currentLabel}</span>
      <Popover>
        <PopoverTrigger
          className="sidebar-release-trigger"
          data-has-update={showDot ? '' : undefined}
          aria-label={triggerLabel}
          title={triggerLabel}
        >
          <span className="sidebar-release-trigger-emoji" aria-hidden="true">
            📥
          </span>
          {showDot && <span className="sidebar-release-dot" aria-hidden="true" />}
        </PopoverTrigger>
        <PopoverContent
          className="sidebar-release-popover"
          anchor={barElement ?? undefined}
          side="top"
          align="center"
          sideOffset={6}
        >
          <div className="sidebar-release-header">
            <PopoverTitle className="sidebar-release-title">
              {status?.hasUpdate ? '发现新版本' : '版本信息'}
            </PopoverTitle>
            <PopoverClose className="sidebar-release-close" aria-label="关闭更新提示">
              <XIcon aria-hidden="true" />
            </PopoverClose>
          </div>
          <div className="sidebar-release-body">
            <PopoverDescription className="sidebar-release-summary">
              {status?.hasUpdate && latestLabel ? (
                <>
                  <span>{`当前版本：${currentLabel}`}</span>
                  <span>{`最新版本：${latestLabel}`}</span>
                </>
              ) : status?.latestVersion ? (
                <>
                  <span>{`当前版本：${currentLabel}`}</span>
                  <span>{`线上最新：${latestLabel}`}</span>
                </>
              ) : currentLabel ? (
                <>
                  <span>{`当前版本：${currentLabel}`}</span>
                  <span>{checking ? '正在检查最新版本……' : '暂未获取到最新版本'}</span>
                </>
              ) : (
                <span>正在检查最新版本……</span>
              )}
            </PopoverDescription>
            {highlights.length > 0 && (
              <ul className="sidebar-release-highlights">
                {highlights.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
            <div className="sidebar-release-actions">
              {status?.hasUpdate && status.downloadUrl ? (
                <>
                  <a
                    className="sidebar-release-primary"
                    href={status.downloadUrl}
                    target="_blank"
                    rel="noopener"
                  >
                    <span className="sidebar-release-emoji" aria-hidden="true">
                      📥
                    </span>
                    下载更新
                  </a>
                  <a
                    className="sidebar-release-link"
                    href={status.releaseUrl}
                    target="_blank"
                    rel="noopener"
                  >
                    <span className="sidebar-release-emoji" aria-hidden="true">
                      🔗
                    </span>
                    详情
                  </a>
                  {showDot && (
                    <PopoverClose className="sidebar-release-subtle" onClick={dismiss}>
                      <span className="sidebar-release-emoji" aria-hidden="true">
                        🔕
                      </span>
                      忽略
                    </PopoverClose>
                  )}
                </>
              ) : (
                <>
                  <a
                    className="sidebar-release-link"
                    href={status?.releaseUrl || 'https://github.com/findxyz/vb-weibo-plus/releases'}
                    target="_blank"
                    rel="noopener"
                  >
                    <span className="sidebar-release-emoji" aria-hidden="true">
                      🔗
                    </span>
                    查看发布页
                  </a>
                  <button
                    type="button"
                    className="sidebar-release-subtle"
                    disabled={checking}
                    onClick={refresh}
                  >
                    <span className="sidebar-release-emoji" aria-hidden="true">
                      🔄
                    </span>
                    {checking ? '检查中…' : '检查更新'}
                  </button>
                </>
              )}
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
