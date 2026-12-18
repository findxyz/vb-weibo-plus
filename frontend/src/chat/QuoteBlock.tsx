import Avatar from './Avatar';
import MessageText from './MessageText';
import type { ResolvedQuoteNode } from './message-quote';

type Props = {
  quote: ResolvedQuoteNode;
};

function flattenQuoteChain(root: ResolvedQuoteNode): ResolvedQuoteNode[] {
  const chain: ResolvedQuoteNode[] = [];
  let current: ResolvedQuoteNode | null = root;
  while (current) {
    chain.push(current);
    current = current.nested;
  }
  return chain.reverse();
}

export default function QuoteBlock({ quote }: Props) {
  const items = flattenQuoteChain(quote);

  return (
    <>
      {items.map((item, index) => {
        const key = `${index}:${item.sender ?? ''}:${item.text}`;
        const stepClass = item.isAdmin ? 'quote-step quote-step-admin' : 'quote-step';
        if (item.isPlaceholder) {
          const label = item.text.trim();
          return (
            <div key={key} className={stepClass}>
              <span className="quote-timeline-dot" aria-hidden="true" />
              <div className="quote-block quote-block-placeholder">
                <span className="quote-placeholder-mark" aria-hidden="true">
                  ↩
                </span>
                {item.sender ? (
                  <>
                    <Avatar
                      className="quote-avatar"
                      name={item.sender}
                      avatar={item.senderAvatar}
                    />
                    <span className="quote-sender">{item.sender}</span>
                    <span className="quote-separator">：</span>
                    <span className="quote-placeholder-text">{label}</span>
                  </>
                ) : (
                  <span className="quote-placeholder-text">{`引用：${label}`}</span>
                )}
              </div>
            </div>
          );
        }

        return (
          <div key={key} className={stepClass}>
            <span className="quote-timeline-dot" aria-hidden="true" />
            <div className="quote-block">
              {item.sender && (
                <div className="quote-header">
                  <Avatar className="quote-avatar" name={item.sender} avatar={item.senderAvatar} />
                  <span className="quote-sender">{item.sender}</span>
                </div>
              )}
              <div className="quote-line">
                <span className="quote-body">
                  <MessageText text={item.text} />
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}
