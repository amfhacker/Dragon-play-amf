import type { EggItemType } from '../types/game';

export interface EggItemMeta {
  id: EggItemType;
  name: string;
  tier: number;
  next: EggItemType | null;
  desc: string;
  cornValue: number;
}

export const EGG_ITEM_META: Record<EggItemType, EggItemMeta> = {
  egg_1: {
    id: 'egg_1',
    name: 'بيضة تنين [1]',
    tier: 1,
    next: 'egg_2',
    desc: 'بيضة تنين بدائية. ادمج اثنتين للحصول على بيضة مدارية.',
    cornValue: 8,
  },
  egg_2: {
    id: 'egg_2',
    name: 'بيضة تنين [2]',
    tier: 2,
    next: 'egg_3',
    desc: 'بيضة بحرية لامعة. ادمجها لترقية عنصر التنين.',
    cornValue: 20,
  },
  egg_3: {
    id: 'egg_3',
    name: 'بيضة السديم [3]',
    tier: 3,
    next: 'egg_4',
    desc: 'بيضة السديم البنفسجية. اجمعها لقرابين المعبد.',
    cornValue: 45,
  },
  egg_4: {
    id: 'egg_4',
    name: 'بيضة الزمرد [4]',
    tier: 4,
    next: 'egg_5',
    desc: 'بيضة تنين الغابات المشتعلة.',
    cornValue: 95,
  },
  egg_5: {
    id: 'egg_5',
    name: 'بيضة الشمس [5]',
    tier: 5,
    next: 'egg_6',
    desc: 'بيضة شمسية مشحونة بالطاقة الذهبية.',
    cornValue: 210,
  },
  egg_6: {
    id: 'egg_6',
    name: 'بيضة الياقوت [6]',
    tier: 6,
    next: 'egg_7',
    desc: 'بيضة الياقوت القرمزية النادرة.',
    cornValue: 420,
  },
  egg_7: {
    id: 'egg_7',
    name: 'بيضة الكريستال [7]',
    tier: 7,
    next: 'egg_8',
    desc: 'بيضة الكريستال السماوية المطلقة.',
    cornValue: 880,
  },
  egg_8: {
    id: 'egg_8',
    name: 'بيضة الأسطورة [8]',
    tier: 8,
    next: 'egg_9',
    desc: 'بيضة أسطورية مشبعة بقوى التنانين العتيقة.',
    cornValue: 1200,
  },
  egg_9: {
    id: 'egg_9',
    name: 'بيضة التنين العظيم [9]',
    tier: 9,
    next: 'egg_10',
    desc: 'بيضة مهيبة تنبض بطاقة الكواكب.',
    cornValue: 1800,
  },
  egg_10: {
    id: 'egg_10',
    name: 'بيضة السيادة المطلقة [10]',
    tier: 10,
    next: 'egg_love',
    desc: 'بيضة السيادة الكونية العظمى.',
    cornValue: 2500,
  },
  egg_love: {
    id: 'egg_love',
    name: 'بيضة القلب الأسطورية ❤️',
    tier: 11,
    next: null,
    desc: 'أندر بيضة تنين تمنح طعام تنين وذهب عند التسليم.',
    cornValue: 3500,
  },
  grapes: {
    id: 'grapes',
    name: 'جوهرة الطاقة [1]',
    tier: 1,
    next: 'chalice',
    desc: 'مورد من صندوق الكنوز. ادمجها لصنع الكأس الإمبراطوري.',
    cornValue: 25,
  },
  chalice: {
    id: 'chalice',
    name: 'الكأس الإمبراطوري [2]',
    tier: 2,
    next: 'cornucopia',
    desc: 'كأس مشتعل بالطاقة. ادمجه لصنع قرن الوفرة.',
    cornValue: 75,
  },
  cornucopia: {
    id: 'cornucopia',
    name: 'قرن الوفرة [3]',
    tier: 3,
    next: 'feast',
    desc: 'قرن الوفرة المليء بجواهر التنانين.',
    cornValue: 210,
  },
  feast: {
    id: 'feast',
    name: 'وليمة التنانين [4]',
    tier: 4,
    next: null,
    desc: 'أثمن قربان يطلبه حراس المعبد في البطولات!',
    cornValue: 540,
  },
  chest: {
    id: 'chest',
    name: 'صندوق الكنوز',
    tier: 0,
    next: null,
    desc: 'افتحه للحصول على جواهر التنين ومعززات الدمج.',
    cornValue: 130,
  },
};
