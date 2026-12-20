export function quoteTime(at: number | string | null | undefined): string {
  if (at == null || at === '') return 'không có giờ tin';
  const date = new Date(typeof at === 'string' && /^\d+$/.test(at) ? Number(at) : at);
  return Number.isNaN(date.getTime()) ? 'không có giờ tin' : date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}
export function appendQuote(draft: string, text: string, source: string, at?: number | string | null): string {
  const gap = !draft ? '' : draft.endsWith('\n\n') ? '' : draft.endsWith('\n') ? '\n' : '\n\n';
  return draft + gap + `> ${source.replace(/[\r\n]+/g, ' ')} - ${quoteTime(at)}\n` + text.replace(/\r\n?/g, '\n').split('\n').map(line => `> ${line}`).join('\n') + '\n\n';
}
