import { BedDouble, Bus, Ellipsis, PartyPopper, ShoppingBag, ShoppingCart, UtensilsCrossed, type LucideIcon } from 'lucide-react';
import type { ExpenseCategory } from '../../../shared/types';

export const CATEGORY_ICONS: Record<ExpenseCategory, LucideIcon> = {
  food: UtensilsCrossed,
  groceries: ShoppingCart,
  lodging: BedDouble,
  transport: Bus,
  entertainment: PartyPopper,
  shopping: ShoppingBag,
  other: Ellipsis,
};
