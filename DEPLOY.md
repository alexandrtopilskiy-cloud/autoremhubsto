# Как запустить AutoRemHub на сервере

Инструкция для VPS с Ubuntu 22.04 или 24.04. На сервере работают три контейнера Docker: база PostgreSQL, само приложение и Caddy, который выдаёт HTTPS-сертификат и отдаёт сайт наружу.

Что понадобится:

- VPS с Ubuntu, минимум 2 ГБ памяти и 20 ГБ диска;
- IP-адрес сервера и пароль root (их присылает хостинг);
- домен, если он есть. Если домена нет, подойдёт бесплатный адрес вида `81-161-118-132.sslip.io`: это IP сервера, где точки заменены дефисами. Он сразу указывает на ваш сервер, и для него тоже выдаётся HTTPS.

HTTPS обязателен: без него браузер не сохранит вход в систему.

## 1. Подключиться к серверу

На компьютере откройте терминал (Windows: «PowerShell», macOS: «Терминал») и введите, подставив свой IP:

```bash
ssh root@81.161.118.132
```

На вопрос `Are you sure you want to continue connecting` ответьте `yes`, затем введите пароль root (при вводе он не отображается, это нормально).

Все следующие команды вводятся уже на сервере.

## 2. Установить Docker и git

```bash
apt update
apt install -y docker.io docker-compose-v2 git
```

Docker Hub часто недоступен с российских серверов, поэтому сразу укажите зеркало:

```bash
mkdir -p /etc/docker
echo '{ "registry-mirrors": ["https://mirror.gcr.io"] }' > /etc/docker/daemon.json
systemctl restart docker
```

Проверка: `docker compose version` должна напечатать номер версии.

## 3. Скачать проект

```bash
cd /opt
git clone https://github.com/alexandrtopilskiy-cloud/autoremhubsto.git
cd autoremhubsto
```

Если репозиторий закрытый, git спросит логин и пароль: введите логин GitHub, а вместо пароля токен, созданный на https://github.com/settings/tokens (Fine-grained token с правом чтения Contents этого репозитория).

## 4. Настроить адрес и пароль базы

```bash
cp deploy/env.example .env
nano .env
```

В редакторе поменяйте две строки:

```
DOMAIN=81-161-118-132.sslip.io
POSTGRES_PASSWORD=придумайте-длинный-пароль-из-латинских-букв-и-цифр
```

Если есть свой домен, впишите его в `DOMAIN`, а у регистратора домена создайте A-запись, указывающую на IP сервера.

Сохранить и выйти: `Ctrl+O`, `Enter`, `Ctrl+X`.

Для Rossko задайте в серверном `.env` постоянный `ENCRYPTION_SECRET`, который Compose передаёт приложению. Автодеплой создаёт секрет в серверном `.env`, если он отсутствует и в базе ещё нет сохранённых ключей интеграций. Если ключи уже сохранены, восстановите прежний секрет. При первой настройке сгенерируйте значение командой `openssl rand -hex 32`. Храните его отдельно от KEY1 и KEY2. `ROSSKO_WSDL_URL` по умолчанию указывает на `https://api.rossko.ru/service/v2.1`. Если Rossko предоставил другой базовый HTTPS-адрес, укажите его в `.env` без имени метода и `?wsdl`. После изменения `.env` пересоздайте контейнер приложения через `docker compose up -d app`.

## 5. Запустить

```bash
docker compose up -d --build
```

Первая сборка идёт 5–10 минут. Когда команда закончится, проверьте, что все три контейнера работают (`Up`):

```bash
docker compose ps
```

Если в списке нет `caddy`, а `docker compose logs caddy` пуст, порты 80/443 на сервере уже занимает другая программа (обычно nginx). Тогда переходите к разделу «Если на сервере уже есть nginx».

Откройте в браузере `https://81-161-118-132.sslip.io` (или свой домен). Сертификат выдаётся при первом заходе, поэтому первая загрузка может занять до минуты.

## 6. Первый вход

Откройте «Регистрация» и создайте свою СТО: компания, ваше имя, почта и пароль. Это ваш кабинет владельца, сотрудников добавляете уже внутри.

Демо-данные на рабочем сервере не нужны. Для пробного стенда их можно добавить командой `docker compose exec app npm run db:seed` (вход `demo@autoremhub.local` / `demo12345`), но тогда смените этот пароль.

## Если на сервере уже есть nginx

Проверка: `ss -tlnp | grep -E ':80 |:443 '`. Если в ответе `nginx`, сайт подключается через него, а Caddy не нужен.

1. В файле `.env` удалите строку `COMPOSE_PROFILES=caddy` (`nano .env`) и перезапустите:

   ```bash
   docker compose rm -sf caddy
   docker compose up -d
   ```

   Приложение теперь доступно nginx по адресу `127.0.0.1:3100` (снаружи этот порт закрыт). Если 3100 уже занят, добавьте в `.env` строку `APP_PORT=3200` и используйте этот номер ниже.

2. Создайте настройку сайта для nginx, подставив свой адрес в `server_name`:

   ```bash
   cat > /etc/nginx/sites-available/autoremhub <<'EOF'
   server {
       listen 80;
       server_name 81-161-118-132.sslip.io;
       client_max_body_size 12m;
       location = /api/offline/workstation/sync {
           client_max_body_size 64m;
           proxy_read_timeout 240s;
           proxy_pass http://127.0.0.1:3100;
           proxy_set_header Host $http_host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
       }
       location / {
           proxy_pass http://127.0.0.1:3100;
           proxy_set_header Host $http_host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
       }
   }
   EOF
   ln -s /etc/nginx/sites-available/autoremhub /etc/nginx/sites-enabled/
   nginx -t && systemctl reload nginx
   ```

3. Получите HTTPS-сертификат (certbot сам допишет его в настройку и будет продлевать):

   ```bash
   apt install -y certbot python3-certbot-nginx
   certbot --nginx -d 81-161-118-132.sslip.io
   ```

   На вопрос про почту введите свою, на условия ответьте `Y`.

После этого сайт открывается по `https://81-161-118-132.sslip.io`.

## Обновление до новой версии

После настройки автообновления (ниже) сайт обновляется сам. Вручную:

```bash
/opt/autoremhubsto/deploy/update.sh
```

Скрипт забирает свежий код, пересобирает сайт и ждёт, пока он ответит. Новые таблицы и поля в базе создаются автоматически при запуске. Данные сохраняются.

## Автообновление

Когда PR влит в `main` и проверки на GitHub зелёные, GitHub сам заходит на сервер и запускает `deploy/update.sh`. Для этого один раз выдайте GitHub отдельный ключ, который умеет только запускать обновление.

1. На сервере под root:

   ```bash
   cd /opt/autoremhubsto && git pull
   ssh-keygen -t ed25519 -N "" -C github-deploy -f /root/.ssh/github_deploy
   echo "command=\"/opt/autoremhubsto/deploy/update.sh\",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding $(cat /root/.ssh/github_deploy.pub)" >> /root/.ssh/authorized_keys
   cat /root/.ssh/github_deploy
   ```

2. Скопируйте всё, что вывела последняя команда, от `-----BEGIN` до `-----END ... KEY-----` включительно.
3. На GitHub откройте репозиторий → Settings → Secrets and variables → Actions → New repository secret. Name: `DEPLOY_SSH_KEY`, Secret: вставьте скопированное, нажмите Add secret.
4. Проверка: GitHub → Actions → Deploy → Run workflow. Через несколько минут шаг «Обновить сайт» станет зелёным, а внизу лога будет «готово».

Номер версии под логотипом (x.xx.xxx) считается сам при сборке: x — поколение, xx — номер дня с обновлениями, xxx — номер обновления за этот день (см. `src/lib/version.ts`).

## Резервная копия базы

Сделать копию (все данные и вложенные файлы хранятся в базе):

```bash
cd /opt/autoremhubsto
docker compose exec -T db pg_dump -U sto sto | gzip > backup-$(date +%F).sql.gz
```

Скачайте файл к себе командой на своём компьютере: `scp root@81.161.118.132:/opt/autoremhubsto/backup-*.sql.gz .`

Чтобы копия делалась каждую ночь в 3:00 и хранилась 14 дней, выполните на сервере:

```bash
mkdir -p /opt/backups
( crontab -l 2>/dev/null; echo '0 3 * * * cd /opt/autoremhubsto && docker compose exec -T db pg_dump -U sto sto | gzip > /opt/backups/sto-$(date +\%F).sql.gz && find /opt/backups -name "sto-*.sql.gz" -mtime +14 -delete' ) | crontab -
```

Восстановить из копии (текущие данные будут заменены):

```bash
docker compose stop app
docker compose exec -T db psql -U sto -d postgres -c "DROP DATABASE sto" -c "CREATE DATABASE sto"
gunzip -c backup-2026-10-20.sql.gz | docker compose exec -T db psql -U sto sto
docker compose start app
```

## Если что-то не работает

- Посмотреть ошибки приложения: `docker compose logs app --tail 50`
- Ошибки HTTPS и сертификата: `docker compose logs caddy --tail 50`. Частые причины: домен ещё не указывает на сервер, или у хостинга закрыты порты 80 и 443 (откройте их в панели хостинга или командой `ufw allow 80,443/tcp`, если включён ufw).
- Перезапустить всё: `docker compose restart`
