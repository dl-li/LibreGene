import { useSyncExternalStore } from 'react';

const ZH = {
  'Codon Table': '密码子表',
  Organism: '生物',
  'Green = preferred codon': '绿色 = 首选密码子',
  Format: '格式',
  'First position': '第一位置',
  'Second position': '第二位置',
  'Third position': '第三位置',
  'Stop codon': '终止密码子',
  Phenylalanine: '苯丙氨酸',
  Leucine: '亮氨酸',
  Serine: '丝氨酸',
  Tyrosine: '酪氨酸',
  Cysteine: '半胱氨酸',
  Tryptophan: '色氨酸',
  Proline: '脯氨酸',
  Histidine: '组氨酸',
  Glutamine: '谷氨酰胺',
  Arginine: '精氨酸',
  Isoleucine: '异亮氨酸',
  Methionine: '甲硫氨酸',
  Threonine: '苏氨酸',
  Asparagine: '天冬酰胺',
  Lysine: '赖氨酸',
  Valine: '缬氨酸',
  Alanine: '丙氨酸',
  'Aspartic acid': '天冬氨酸',
  'Glutamic acid': '谷氨酸',
  Glycine: '甘氨酸',
  'Thale cress': '拟南芥',
  'Fruit fly': '果蝇',
  Zebrafish: '斑马鱼',
  Nematode: '秀丽隐杆线虫',
  Bacillus: '枯草芽孢杆菌',
  Chicken: '鸡',
  'House mouse': '家鼠',
  Human: '人',
  Mouse: '小鼠',
  'Budding yeast': '酿酒酵母',
};

function subscribeLanguage(callback) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  return () => observer.disconnect();
}

export function useTranslation() {
  const lang = useSyncExternalStore(
    subscribeLanguage,
    () => document.documentElement.lang,
    () => 'en',
  );
  const t = (text, values) => {
    let translated = lang.startsWith('zh') ? ZH[text] || text : text;
    if (values) {
      translated = translated.replace(/\{(\w+)\}/g, (match, key) =>
        Object.hasOwn(values, key) ? String(values[key]) : match,
      );
    }
    return translated;
  };
  return { t };
}

export function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}
