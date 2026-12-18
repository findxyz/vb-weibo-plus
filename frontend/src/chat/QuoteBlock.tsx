import MessageText from './MessageText';
import type { ResolvedQuoteNode } from './message-quote';

type Props = {
  quote: ResolvedQuoteNode;
  depth?: number;
};

export default function QuoteBlock({ quote, depth = 0 }: Props) {
  const depthClasses =
    depth === 0
      ? 'quote-block'
      : depth % 2 === 1
        ? 'quote-block quote-block-nested quote-block-odd'
        : 'quote-block quote-block-nested quote-block-even';

  if (quote.isPlaceholder) {
    const label = quote.text.trim();
    return (
      <div className={`${depthClasses} quote-block-placeholder`}>
        <span className="quote-placeholder-mark" aria-hidden="true">
          ↩
        </span>
        {quote.sender ? (
          <>
            <span className="quote-sender">{`@${quote.sender}`}</span>
            <span className="quote-separator">：</span>
            <span className="quote-placeholder-text">{label}</span>
          </>
        ) : (
          <span className="quote-placeholder-text">{`引用：${label}`}</span>
        )}
      </div>
    );
  }

  return (
    <div className={depthClasses}>
      <div className="quote-line">
        {quote.sender && (
          <>
            <span className="quote-sender">{`@${quote.sender}`}</span>
            <span className="quote-separator">：</span>
          </>
        )}
        <span className="quote-body">
          <MessageText text={quote.text} />
        </span>
      </div>
      {quote.nested && (
        <div className="quote-nested">
          <QuoteBlock quote={quote.nested} depth={depth + 1} />
        </div>
      )}
    </div>
  );
}
