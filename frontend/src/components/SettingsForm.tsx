import { useEffect } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { SectionHeading } from '@/components/SectionHeading';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { SettingsResponse, SettingsUpdate } from '@/types/api';

/** netkeiba に負荷をかけないための下限。API 側の MIN_RATE_SECONDS と同じ値にする。 */
const MIN_SECONDS = 3;
const seconds = z.coerce.number().min(MIN_SECONDS, `${MIN_SECONDS} 秒以上にしてください`);

const schema = z
  .object({ rate_min_seconds: seconds, rate_max_seconds: seconds, night_min_seconds: seconds })
  .refine((v) => v.rate_max_seconds >= v.rate_min_seconds, {
    message: '最短の間隔以上にしてください',
    path: ['rate_max_seconds'],
  });

type FormValues = z.infer<typeof schema>;

const FIELDS: { name: keyof FormValues; label: string }[] = [
  { name: 'rate_min_seconds', label: '最短の間隔' },
  { name: 'rate_max_seconds', label: '最長の間隔' },
  { name: 'night_min_seconds', label: '夜間（22時〜5時）の最短の間隔' },
];

interface SettingsFormProps {
  defaults: SettingsResponse;
  onSubmit: (values: SettingsUpdate) => void;
  isPending: boolean;
}

export function SettingsForm({ defaults, onSubmit, isPending }: SettingsFormProps) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: defaults });

  useEffect(() => reset(defaults), [defaults, reset]);

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="flex max-w-xl flex-col gap-4" noValidate>
      <SectionHeading>netkeiba からの取得間隔</SectionHeading>
      <p className="text-sm text-muted-foreground">
        ページを 1 件取得するたびに、最短と最長の間で無作為に選んだ秒数だけ待機します。次の取り込みから反映されます。
      </p>
      {FIELDS.map(({ name, label }) => (
        <div key={name} className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-4">
            <label htmlFor={name} className="text-sm">
              {label}
            </label>
            <span className="flex items-center gap-2 text-sm">
              <Input
                id={name}
                type="number"
                step="0.5"
                min={MIN_SECONDS}
                className="w-28 text-right font-mono tabular-nums"
                aria-invalid={errors[name] ? true : undefined}
                {...register(name)}
              />
              秒
            </span>
          </div>
          {errors[name] && (
            <p className="text-right text-xs text-destructive">{errors[name]?.message}</p>
          )}
        </div>
      ))}
      <Button type="submit" className="self-end" disabled={!isDirty || isPending}>
        {isPending ? '保存中…' : '変更を保存'}
      </Button>
    </form>
  );
}
