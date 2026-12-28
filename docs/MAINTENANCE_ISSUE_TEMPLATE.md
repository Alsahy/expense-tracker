## قائمة الصيانة الشهرية

- [ ] آخر تقرير Health (تبويب Actions → Maintenance) أخضر لـ prod، وآخر backup أقل من 30 ساعة
- [ ] حجم الـ DB أقل من 70% من 500MB (Supabase → Reports → Database)
- [ ] راجع PRs بتاعة Dependabot وادمج اللي CI بتاعه أخضر (patch/minor الأول)
- [ ] راجع نتيجة `npm audit` تحت — أي ثغرة high/critical تتعالج في أسرع وقت
- [ ] جرّب استرجاع backup على بيئة dev (تمرين الاسترجاع)
- [ ] راجع تاريخ انتهاء الـ tokens (`BACKUP_REPO_TOKEN`, Cloudflare, Sentry) وجدّد اللي قارب
- [ ] راجع أخطاء Sentry الجديدة
- [ ] لو في شهر زوجي من مواعيد التدوير: دوّر المفاتيح (docs/SECURITY_OPS_AR.md)

الخطوات التفصيلية: `docs/MAINTENANCE_AR.md`
