# BIBI V9.1 · проект за периодичен локален notifier

Процедурата е неактивна. Стартиране по график изисква отделно одобрение. Предвиден е отделен потребителски systemd timer в същата WSL среда и PID namespace като V7. Използва се текущият потребител без повишаване на права. Съществуващите worker, dashboard, cron и Windows Scheduled Task остават извън процедурата.

1. Фиксирайте абсолютните пътища до отделните чисти V7 и V9.1 checkouts. Задайте точния прегледан V9.1 SHA, без branch или tag.
2. За бъдещия oneshot използвайте командния блок по-долу. Той проверява двата checkout-а при всяко стартиране. notifier чете V7 отчетите, а новите сигнали се пазят само в `~/gt63-bibi/v9/notices`.
3. При одобрение стартирайте oneshot ръчно веднъж и сверете журнала и известията. Код 1 изисква преглед. Не задавайте автоматичен restart. Едва след отделна проверка на този резултат може да се свърже отделен timer с `OnCalendar=*:0/5` и `Persistent=false`. Един и същ oneshot не се стартира повторно, докато е активен.
4. За спиране деактивирайте само бъдещия notifier timer. Запазете журналите и известията. Процедурата не освобождава lock, не изпълнява задачи и не променя одобрения.

```bash
set -eu
worker_dir=/absolute/path/to/v7-checkout
observer_dir=/absolute/path/to/v91-checkout
worker_sha=0168562c98812d0b223594cacefd291c66850d17
observer_sha=REPLACE_WITH_EXACT_APPROVED_V91_SHA
cd "$worker_dir"
test "$(git rev-parse HEAD)" = "$worker_sha"
test -z "$(git status --porcelain --untracked-files=no)"
cd "$observer_dir"
test "$(git rev-parse HEAD)" = "$observer_sha"
test -z "$(git status --porcelain --untracked-files=no)"
exec /usr/bin/node test/bibi-v9-operations.js "$observer_sha" --notify
```
