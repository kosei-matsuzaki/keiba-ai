import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { SettingsForm } from '@/components/SettingsForm';
import { Skeleton } from '@/components/ui/skeleton';
import { useSettings, useUpdateSettings } from '@/hooks/useSettings';
import { formatErrorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { SettingsUpdate } from '@/types/api';

export function Settings() {
  const settings = useSettings();
  const update = useUpdateSettings();

  function save(values: SettingsUpdate) {
    update.mutate(values, {
      onSuccess: () => toast.success('設定を保存しました'),
      onError: async (err) =>
        toast.error('保存できませんでした', {
          description: await formatErrorMessage(err),
          action: { label: '再試行', onClick: () => save(values) },
        }),
    });
  }

  return (
    <div className="flex flex-col gap-8 p-4 sm:p-6">
      <PageHeader title="設定" />
      {settings.isPending ? (
        <Skeleton className="h-64 w-full max-w-xl" />
      ) : settings.isError ? (
        <EmptyState
          message="設定を読み込めませんでした"
          description="API が起動しているか確認してください。"
        />
      ) : (
        <SettingsForm defaults={settings.data} onSubmit={save} isPending={update.isPending} />
      )}
    </div>
  );
}
