export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatClock(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const STATUS_LABEL: Record<string, string> = {
  ready: '待开始',
  running: '进行中',
  finished: '已完成',
};

export function scoreTone(score: number): 'good' | 'mid' | 'low' {
  if (score >= 80) return 'good';
  if (score >= 65) return 'mid';
  return 'low';
}

export function formatSessionTitle(title: string): string {
  return title.replace(/\s*·\s*/g, ' / ');
}

export function defaultSessionTitle(scenarioName: string, documentName: string): string {
  const baseName = documentName.replace(/\.[^.]+$/, '');
  return `${scenarioName} / ${baseName}`.slice(0, 80);
}
