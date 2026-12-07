import { Copy, Send } from 'lucide-react';
import { Button, Sheet, toast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { copyText, shareLink } from '../../lib/telegram';

export function LinkSheet({
  title,
  url,
  hint,
  shareText,
  onClose,
}: {
  title: string;
  url: string;
  hint: string;
  shareText: string;
  onClose: () => void;
}) {
  const copy = async () => {
    if (await copyText(url)) toast(t('common.copied'));
    else toast(t('common.copyFailed'), { tone: 'error' });
  };

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="flex flex-col gap-3 pb-[calc(8px+var(--safe-bottom))]">
        <p className="rounded-xl bg-surface-2 px-3.5 py-3 text-sm break-all select-all">{url}</p>
        <p className="text-[13px] text-ink-2">{hint}</p>
        <Button icon={Send} onClick={() => shareLink(url, shareText)}>
          {t('common.share')}
        </Button>
        <Button variant="secondary" icon={Copy} onClick={() => void copy()}>
          {t('common.copy')}
        </Button>
      </div>
    </Sheet>
  );
}
