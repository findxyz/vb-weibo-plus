export type Markdown = { render: (text: string) => string };

let markdownPromise: Promise<Markdown> | null = null;

export function loadMarkdown(): Promise<Markdown> {
  if (!markdownPromise) {
    markdownPromise = Promise.all([import('marked'), import('dompurify')])
      .then(([markedModule, purifyModule]) => ({
        render: (text: string) =>
          purifyModule.default.sanitize(markedModule.marked.parse(text) as string),
      }))
      .catch((error) => {
        markdownPromise = null;
        throw error;
      });
  }
  return markdownPromise;
}
