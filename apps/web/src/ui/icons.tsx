import { Banknote, Bus, Briefcase, CircleEllipsis, CreditCard, GraduationCap, Gift, HandCoins, HeartPulse, Landmark, Package, PiggyBank, Plane, Receipt, Scale, Shirt, ShoppingCart, Smartphone, Tag, Undo2, Utensils, Wallet, type LucideIcon } from 'lucide-react';

const MAP: Record<string, LucideIcon> = {
  bus: Bus, utensils: Utensils, 'shopping-cart': ShoppingCart, receipt: Receipt, 'heart-pulse': HeartPulse, shirt: Shirt, package: Package,
  'graduation-cap': GraduationCap, plane: Plane, gift: Gift, landmark: Landmark, 'hand-coins': HandCoins, 'piggy-bank': PiggyBank,
  'circle-ellipsis': CircleEllipsis, scale: Scale, banknote: Banknote, briefcase: Briefcase, 'undo-2': Undo2, tag: Tag,
  smartphone: Smartphone, 'credit-card': CreditCard, wallet: Wallet,
};
export function NamedIcon({ name, className = 'h-6 w-6' }: { name: string | null | undefined; className?: string }) {
  const I = (name && MAP[name]) || CircleEllipsis;
  return <I className={className} aria-hidden="true" />;
}
export const ACCOUNT_ICON: Record<string, string> = { cash: 'banknote', wallet: 'smartphone', card: 'credit-card', bank: 'landmark', prepaid: 'credit-card', savings_circle: 'piggy-bank', custody: 'hand-coins', other: 'wallet' };
