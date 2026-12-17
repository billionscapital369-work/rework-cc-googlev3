import { AppLanguage } from '../domain/models';

const HINDI_MARATHI_MAP: Record<string, string> = {
  'dr.': 'डॉ.',
  dr: 'डॉ.',
  doctor: 'डॉक्टर',
  ramesh: 'रमेश',
  suresh: 'सुरेश',
  rajesh: 'राजेश',
  rahul: 'राहुल',
  amit: 'अमित',
  priya: 'प्रिया',
  pooja: 'पूजा',
  anjali: 'अंजलि',
  sunil: 'सुनील',
  anil: 'अनिल',
  kumar: 'कुमार',
  sharma: 'शर्मा',
  patil: 'पाटील',
  deshmukh: 'देशमुख',
  kulkarni: 'कुलकर्णी',
  joshi: 'जोशी',
  patel: 'पटेल',
  reddy: 'रेड्डी',
  rao: 'राव',
  kiran: 'किरण',
  vijay: 'विजय',
  ashok: 'अशोक',
};

const KANNADA_MAP: Record<string, string> = {
  'dr.': 'ಡಾ.',
  dr: 'ಡಾ.',
  doctor: 'ಡಾಕ್ಟರ್',
  ramesh: 'ರಮೇಶ್',
  suresh: 'ಸುರೇಶ್',
  rajesh: 'ರಾಜೇಶ್',
  rahul: 'ರಾಹುಲ್',
  amit: 'ಅಮಿತ್',
  priya: 'ಪ್ರಿಯಾ',
  pooja: 'ಪೂಜಾ',
  anjali: 'ಅಂಜಲಿ',
  sunil: 'ಸುನಿಲ್',
  anil: 'ಅನಿಲ್',
  kumar: 'ಕುಮಾರ್',
  sharma: 'ಶರ್ಮಾ',
  patil: 'ಪಾಟೀಲ್',
  deshmukh: 'ದೇಶಮುಖ್',
  kulkarni: 'ಕುಲಕರ್ಣಿ',
  joshi: 'ಜೋಷಿ',
  patel: 'ಪಟೇಲ್',
  reddy: 'ರೆಡ್ಡಿ',
  rao: 'ರಾವ್',
  kiran: 'ಕಿರಣ್',
  vijay: 'ವಿಜಯ್',
  ashok: 'ಅಶೋಕ್',
};

export function transliterateName(name: string, language: AppLanguage): string {
  if (!name.trim() || language === AppLanguage.ENGLISH) return name;
  const map = language === AppLanguage.KANNADA ? KANNADA_MAP : HINDI_MARATHI_MAP;
  return name
    .split(/\s+/)
    .map((word) => {
      const cleanKey = word.toLowerCase().replace(/[^a-z.]/g, '');
      if (map[cleanKey]) return map[cleanKey];
      if (word.toLowerCase() === 'dr.' || word.toLowerCase() === 'dr') {
        return language === AppLanguage.KANNADA ? 'ಡಾ.' : 'डॉ.';
      }
      return word;
    })
    .join(' ');
}
