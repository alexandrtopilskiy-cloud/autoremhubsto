import Image from "next/image";

const masterSettings = { src: "/help/offline/master-settings.png", width: 714, height: 235 };
const workstationDownload = { src: "/help/offline/workstation-download.png", width: 714, height: 236 };
const workstationLinked = { src: "/help/offline/workstation-linked.png", width: 714, height: 126 };

export const offlineReserveSections = [
  { id: "appoint-master", title: "1. Назначить мастера" },
  { id: "pair-workstation", title: "2. Привязать ПК" },
  { id: "check-workstation", title: "3. Проверить привязку" },
  { id: "view-orders-offline", title: "4. Открыть заказ-наряды без интернета" },
  { id: "questions", title: "Частые вопросы" },
] as const;

function Screenshot({ image, alt, caption }: { image: { src: string; width: number; height: number }; alt: string; caption: string }) {
  return (
    <figure className="space-y-2">
      <a href={image.src} target="_blank" rel="noreferrer" aria-label={`Открыть изображение: ${alt}`} className="block rounded-md border border-slate-200">
        <Image {...image} alt={alt} unoptimized className="h-auto w-full rounded-md" />
      </a>
      <figcaption className="text-sm text-slate-600">{caption}</figcaption>
    </figure>
  );
}

export function OfflineReserveGuide() {
  const [master, pairing, check, viewOrders, questions] = offlineReserveSections;
  return (
    <div className="space-y-7 text-[15px] leading-relaxed text-slate-700">
      <p>Для каждой СТО можно назначить одного мастера офлайн-резерва и привязать один рабочий компьютер. Для первичной настройки нужны интернет и ПК с Windows x64.</p>
      <p className="rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-blue-950">
        Программа открывает серверный кабинет при наличии связи. После потери связи сотрудники продолжают просмотр, а назначенный мастер работает с локальной базой на резервном ПК.
      </p>

      <section id={master.id} className="scroll-mt-4 space-y-3 border-t border-slate-200 pt-5">
        <h3 className="text-lg font-semibold text-slate-900">{master.title}</h3>
        <p>Этот шаг выполняет владелец СТО.</p>
        <ol className="list-decimal space-y-1 pl-6">
          <li>Откройте <strong>Управление → Настройки компании → Офлайн-резерв</strong>.</li>
          <li>В поле <strong>«Мастер офлайн-резерва»</strong> выберите сотрудника и нажмите <strong>«Сохранить мастера»</strong>. Для загрузки снимка владелец назначает мастером себя.</li>
        </ol>
        <Screenshot image={masterSettings} alt="Поле выбора мастера и кнопка «Сохранить мастера»" caption="Карточка офлайн-резерва в настройках компании." />
      </section>

      <section id={pairing.id} className="scroll-mt-4 space-y-3 border-t border-slate-200 pt-5">
        <h3 className="text-lg font-semibold text-slate-900">{pairing.title}</h3>
        <p>Назначенный мастер выполняет эти действия на компьютере, который будет использоваться для резерва.</p>
        <ol className="list-decimal space-y-1 pl-6">
          <li>Войдите в кабинет под аккаунтом мастера и откройте <strong>«Резервный ПК»</strong> в левом меню.</li>
          <li>Установите <a href="/downloads/windows-cabinet" className="text-blue-600 underline">Программу для Windows x64</a> и нажмите <strong>Ctrl+Shift+L</strong>, чтобы открыть настройку офлайн-кабинета.</li>
          <li>На сайте нажмите <strong>«Получить код привязки»</strong>, затем <strong>«Скопировать код»</strong>. Код действует 10 минут.</li>
          <li>Вставьте код в поле «Код привязки с сайта» на шаге 1 и нажмите <strong>«Привязать ПК»</strong>. Дождитесь сообщения об успешной привязке.</li>
        </ol>
        <Screenshot image={workstationDownload} alt="Ссылка скачивания AutoRemHub-PC.exe и кнопка «Получить код привязки»" caption="На странице «Резервный ПК» можно скачать программу и получить код." />
      </section>

      <section id={check.id} className="scroll-mt-4 space-y-3 border-t border-slate-200 pt-5">
        <h3 className="text-lg font-semibold text-slate-900">{check.title}</h3>
        <p>Вернитесь в кабинет и нажмите <strong>«Проверить статус»</strong>. Если привязка завершена, вы увидите <strong>«ПК привязан»</strong> и имя компьютера. Владелец видит имя этого ПК в карточке «Офлайн-резерв».</p>
        <Screenshot image={workstationLinked} alt="Статус «ПК привязан» и имя тестового компьютера PRIEMKA-01" caption="Подтверждение привязки в кабинете мастера." />
      </section>

      <section id={viewOrders.id} className="scroll-mt-4 space-y-3 border-t border-slate-200 pt-5">
        <h3 className="text-lg font-semibold text-slate-900">{viewOrders.title}</h3>
        <ol className="list-decimal space-y-1 pl-6">
          <li>На привязанном ПК войдите на сайт под аккаунтом владельца, назначенного мастером. В разделе «Резервный ПК» получите код загрузки для установленной Программы.</li>
          <li>Нажмите <strong>«Получить код загрузки»</strong>. Откройте локальный кабинет сочетанием <strong>Ctrl+Shift+L</strong>. Вставьте второй код в поле «Код загрузки снимка» на шаге 2, задайте локальный пароль и нажмите <strong>«Загрузить снимок»</strong>.</li>
          <li>Дождитесь в программе статуса <strong>«Онлайн · Базы синхронизированы»</strong>. Для обычной работы вернитесь в веб-кабинет через Ctrl+Shift+O.</li>
          <li>Держите Программу запущенной на резервном ПК. При потере связи войдите с email владельца и локальным паролем. Сначала доступен просмотр. Запись разрешена только при статусе «Офлайн · Запись на этом ПК». После восстановления связи дождитесь статуса «Онлайн · Базы синхронизированы».</li>
        </ol>
      </section>

      <section id={questions.id} className="scroll-mt-4 space-y-2 border-t border-slate-200 pt-5">
        <h3 className="mb-3 text-lg font-semibold text-slate-900">{questions.title}</h3>
        <details className="rounded-md border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer font-medium text-slate-900">Почему я не вижу «Резервный ПК»?</summary>
          <p className="mt-2">Пункт доступен только мастеру, которого владелец назначил для вашей СТО. Проверьте, под каким аккаунтом вы вошли.</p>
        </details>
        <details className="rounded-md border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer font-medium text-slate-900">Что делать, если код истёк или уже использован?</summary>
          <p className="mt-2">Нажмите «Проверить статус». Затем получите новый код привязки или загрузки в зависимости от действия, которое хотите повторить.</p>
        </details>
        <details className="rounded-md border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer font-medium text-slate-900">Как обновить данные на резервном ПК?</summary>
          <p className="mt-2">Оставьте Программу запущенной с доступом в интернет. После первичной настройки она обновляет локальную копию автоматически.</p>
        </details>
        <details className="rounded-md border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer font-medium text-slate-900">Что означает статус сверки данных?</summary>
          <p className="mt-2">Привязка ПК и загрузка снимка не гарантируют готовность резерва. Проверьте раздел «Резервный ПК» на сайте и «Режим работы» → «Состояние синхронизации» в программе. В случае ошибки запишите её текст и время последней сверки. Повторно привязывать ПК не нужно.</p>
        </details>
        <details className="rounded-md border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer font-medium text-slate-900">Как заменить компьютер или мастера?</summary>
          <p className="mt-2">До включения автоматического резерва владелец может отвязать ПК в настройках СТО. Для активного резерва смена ПК и мастера закрыта, чтобы сохранить локальные изменения.</p>
        </details>
      </section>
    </div>
  );
}
