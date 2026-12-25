import { EdgeValidation } from '@/components/EdgeValidation';
import { PageHeader } from '@/components/PageHeader';

/** 購入候補を選ぶモデルの説明と、過去のレースでの成績。 */
export function Models() {
  return (
    <div className="flex flex-col gap-8 p-4 sm:p-6">
      <PageHeader title="モデル" />
      <EdgeValidation />
    </div>
  );
}
