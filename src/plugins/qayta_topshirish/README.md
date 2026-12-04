# Qayta topshirish (Retake) plagini

**Joylashuv:** `src/plugins/qayta_topshirish/`  
**Prefiks:** `/qayta_topshirish`  
**Maqsad:** Universitetda talabalarning akademik qarzdorlik, bahoni oshirish yoki uzrli sabab bilan fanlarni qayta topshirish uchun onlayn ariza yuborish, dekanat tomonidan tasdiqlash/rad etish va o'qituvchi tomonidan yakuniy natija kiritish jarayonini avtomatlashtirish.

## Rollar va imkoniyatlar (RBAC)

- **Talaba (`student`)**: Faol fanlar ro'yxatidan ariza yuboradi, faqat o'z arizalari holati va bahosini kuzatadi.
- **Dekanat (`dekanat`, `admin`)**: `userScope` doirasida o'z fakulteti talabalarining arizalarini ko'radi, tasdiqlaydi (o'qituvchi va sana belgilaydi) yoki sabab bilan rad etadi, hamda fanlar katalogini yuritadi.
- **O'qituvchi (`teacher`)**: O'ziga biriktirilgan va tasdiqlangan arizalarni ko'radi, yakuniy ball (0–100) va xulosa kiritib arizani `yakunlandi` holatiga o'tkazadi.

## Marshrutlar

| Metod | URL | Rollar | Tavsif |
|---|---|---|---|
| `GET` | `/qayta_topshirish` | Barchasi | Rolga mos arizalar ro'yxati va filtrlar |
| `GET` | `/qayta_topshirish/ariza-berish` | `student` | Yangi ariza formasi |
| `POST` | `/qayta_topshirish/ariza-berish` | `student` | Arizani saqlash |
| `GET` | `/qayta_topshirish/ariza/:id` | Barchasi | Ariza tafsilotlari va boshqaruv kartochkasi |
| `POST` | `/qayta_topshirish/ariza/:id/status` | `dekanat`, `admin` | Tasdiqlash / rad etish |
| `POST` | `/qayta_topshirish/ariza/:id/baho` | `teacher` | Yakuniy ball va xulosa kiritish |
| `GET` | `/qayta_topshirish/fanlar` | `admin`, `dekanat` | Fanlar katalogi |
| `POST` | `/qayta_topshirish/fanlar` | `admin`, `dekanat` | Yangi fan qo'shish |

## Ma'lumotlar bazasi

`migrations/001_init.sql` fayli `npm run migrate` vaqtida avtomatik qo'llanadi va quyidagi jadvallarni yaratadi:
- `qayta_topshirish_fanlar`
- `qayta_topshirish_arizalar`

## Ishga tushirish va test

```bash
npm install
npm run migrate
npm run seed
npm run dev
npm test
```
