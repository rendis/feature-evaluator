import { Check, Copy } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

interface ApiKeyCreatedDialogProps {
  open: boolean;
  rawKey: string;
  onDismiss: () => void;
}

export function ApiKeyCreatedDialog({ open, rawKey, onDismiss }: ApiKeyCreatedDialogProps) {
  const { t } = useTranslation('settings');
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const field = useRef<HTMLTextAreaElement>(null);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawKey);
      setCopyStatus('copied');
    } catch {
      field.current?.focus();
      field.current?.select();
      setCopyStatus('failed');
    }
  };

  return (
    <AlertDialog open={open}>
      <AlertDialogContent
        className="sm:max-w-md"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          field.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('apiKeys.keyCreated')}</AlertDialogTitle>
          <AlertDialogDescription>{t('apiKeys.keyWarning')}</AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex min-w-0 items-center gap-2">
          <textarea
            ref={field}
            readOnly
            rows={4}
            aria-label={t('apiKeys.keyCreated')}
            className="bg-muted min-w-0 flex-1 rounded-md p-3 font-mono text-sm break-all"
            value={rawKey}
          />
          <Button
            variant="outline"
            size="icon"
            aria-label={t('apiKeys.copyKey')}
            onClick={handleCopy}
          >
            {copyStatus === 'copied' ? <Check /> : <Copy />}
          </Button>
        </div>
        {copyStatus === 'failed' ? <p role="alert">{t('apiKeys.copyFailed')}</p> : null}
        {copyStatus === 'copied' ? <p role="status">{t('apiKeys.copySuccess')}</p> : null}

        <AlertDialogFooter>
          <AlertDialogAction onClick={onDismiss}>{t('apiKeys.keyCopied')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
