/**
 * sonner の toast API をアプリ全体に向けて再エクスポートするだけの層。
 *
 *   import { toast } from '@/lib/toast'
 *   toast.success('保存しました')
 *   toast.error('エラーが発生しました')
 *
 * components/ui/ ではなく lib/ に置いているのは、コンポーネントではなく関数であり、
 * hooks から呼ぶため。ui/ に置いていた頃は、hooks -> components という
 * 逆向きの依存が 5 本あった。画面に表示する <Toaster> は components 側にある。
 */
export { toast } from 'sonner';
