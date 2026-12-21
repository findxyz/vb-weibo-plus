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
        const classes = ['quote-block'];
        if (item.isPlaceholder) classes.push('quote-block-placeholder');
        if (item.isAdmin) classes.push('quote-block-admin');

        return (
          <div key={key} className={classes.join(' ')}>
            <div className="quote-header">
              {item.sender ? (
                <>
                  <Avatar className="quote-avatar" name={item.sender} avatar={item.senderAvatar} />
                  <span className="quote-sender">{item.sender}</span>
                </>
              ) : (
                <>
                  <span className="quote-avatar quote-avatar-unknown" aria-hidden="true">
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.3"
                      aria-hidden="true"
                    >
                      <path d="M1.5 2.5h9v6h-5l-2.5 2v-2h-1.5z" fill="var(--surface)" />
                      <path d="M3.5 4.8h5M3.5 6.6h3.2" strokeLinecap="round" />
                    </svg>
                  </span>
                  <span className="quote-sender quote-sender-unknown">原消息</span>
                </>
              )}
            </div>
            <div className="quote-line">
              <span className="quote-body">
                {item.isPlaceholder ? item.text.trim() : <MessageText text={item.text} />}
              </span>
            </div>
          </div>
        );
      })}
    </>
  );
}
