import { expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { orderProgress } from "@/lib/order-progress";
import { registerCompany } from "@/lib/services/accounts";
import { bookExistingOrder, createWorkplace, updateAppointment, updateOrderAppointment, rescheduleAppointment } from "@/lib/services/appointments";
import { addVehicle, createClient } from "@/lib/services/clients";
import { ORDER_FILTERS, ORDER_SORTS, searchOrders, findBookableOrders } from "@/lib/services/lists";
import { createOrder, updateOrderHeader } from "@/lib/services/orders";
import { latestVehicleMileages } from "@/lib/services/vehicle-mileage";
import { parseListQuery } from "@/lib/list-query";

async function fixture() {
  const { company } = await registerCompany({
    name: "Владелец", companyName: "Тест расписания", email: "schedule-order@example.test", password: "password123",
  });
  const client = await createClient(company.id, { name: "Иванов Сергей", phone: "+7 (999) 123-45-67" });
  const vehicle = await addVehicle(company.id, client.id, { make: "Toyota", model: "Camry", plate: "А555ВА78", vin: "JT000000000000001" });
  const post = await createWorkplace(company.id, { name: "Пост 1" });
  return { companyId: company.id, clientId: client.id, vehicleId: vehicle.id, workplaceId: post.id };
}

it("синхронизирует заказ-наряд с записью и допускает только одно бронирование занятого интервала", async () => {
  const { companyId, workplaceId, clientId, vehicleId } = await fixture();
  const data = { clientId, vehicleId };
  const slot = { workplaceId, bookingStart: "2026-11-30T23:30", bookingEnd: "2026-12-01T10:00" };
  await expect(createOrder(companyId, data, [slot, slot])).rejects.toThrow("уже занято");
  expect(await prisma.workOrder.count({ where: { companyId } })).toBe(0);
  expect(await prisma.appointment.count({ where: { companyId } })).toBe(0);
  const order = await createOrder(companyId, data, slot);
  const booking = await prisma.appointment.findFirstOrThrow({ where: { orderId: order.id } });
  expect(booking).toMatchObject({ clientId, vehicleId, startAt: new Date("2026-11-30T20:30:00Z"), endAt: new Date("2026-12-01T07:00:00Z") });
  await expect(createOrder(companyId, data, slot)).rejects.toThrow("уже занято");
  expect(await prisma.workOrder.count({ where: { companyId } })).toBe(1);

  await updateAppointment(companyId, booking.id, { workplaceId, date: "2026-12-01", start: "10:00", end: "11:00", clientId });
  expect((await prisma.appointment.findUniqueOrThrow({ where: { id: booking.id } })).vehicleId).toBe(vehicleId);
  await updateOrderAppointment(companyId, order.id, booking.id, {});
  expect((await prisma.appointment.findUniqueOrThrow({ where: { id: booking.id } })).stage).toBe("CANCELLED");

  const second = await createOrder(companyId, data);
  const results = await Promise.allSettled([
    bookExistingOrder(companyId, order.id, slot),
    bookExistingOrder(companyId, second.id, slot),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(await prisma.appointment.count({ where: { companyId, stage: { not: "CANCELLED" } } })).toBe(1);
});

it("согласует фильтр статуса с границами времени, ищет по фрагментам и показывает последний пробег по дате", async () => {
  const { companyId, workplaceId, clientId, vehicleId } = await fixture();
  const data = { clientId, vehicleId };
  const created = await createOrder(companyId, { ...data, mileage: 42000 });
  const visiting = await createOrder(companyId, { ...data, mileage: 40000 },
    { workplaceId, bookingStart: "2026-11-30T10:00", bookingEnd: "2026-11-30T11:00" });
  const done = await createOrder(companyId, data);
  await prisma.workOrder.update({ where: { id: done.id }, data: { status: "POSTED", stage: "CLOSED" } });
  await prisma.workOrder.update({ where: { id: created.id }, data: { acceptedAt: new Date("2026-11-28T12:00Z") } });
  expect((await latestVehicleMileages(companyId, [vehicleId]))[vehicleId]?.mileage).toBe(40000);
  const source = { status: "DRAFT" as const, appointments: await prisma.appointment.findMany({ where: { orderId: visiting.id } }) };
  const options = { sorts: ORDER_SORTS, sort: "number" as const, filters: ORDER_FILTERS };
  for (const [time, progress] of [
    ["2026-11-30T06:59:59Z", "BOOKED"], ["2026-11-30T07:00:00Z", "ACTIVE"],
    ["2026-11-30T09:00:00Z", "ACTIVE"], ["2026-11-30T09:00:00.001Z", "OVERDUE"],
  ]) {
    const now = new Date(time);
    expect(orderProgress(source, now)).toBe(progress);
    const query = parseListQuery({ q: "иван CAM 89991234567", status: progress }, options);
    expect((await searchOrders(companyId, query, 180, now)).rows.map((row) => row.id)).toEqual([visiting.id]);
  }
  source.appointments.push(await bookExistingOrder(companyId, visiting.id, {
    workplaceId, bookingStart: "2026-12-01T10:00", bookingEnd: "2026-12-01T11:00",
  }));
  for (const [time, progress] of [["2026-11-30T08:30:00Z", "ACTIVE"], ["2026-11-30T09:30:00Z", "BOOKED"]]) {
    const now = new Date(time);
    expect(orderProgress(source, now)).toBe(progress);
    const query = parseListQuery({ q: "иван CAM 89991234567", status: progress }, options);
    expect((await searchOrders(companyId, query, 180, now)).rows.map((row) => row.id)).toEqual([visiting.id]);
  }
  const createdQuery = parseListQuery({ status: "CREATED" }, options);
  expect((await searchOrders(companyId, createdQuery, 180)).rows.map((row) => row.id)).toEqual([created.id]);
  const doneQuery = parseListQuery({ status: "DONE" }, options);
  expect((await searchOrders(companyId, doneQuery, 180)).rows.map((row) => row.id)).toEqual([done.id]);
});

it("добавляет вторую запись из календаря и копирует её, сохраняя исходные записи", async () => {
  const { companyId, workplaceId, clientId, vehicleId } = await fixture();
  const data = { clientId, vehicleId };
  const post = await createWorkplace(companyId, { name: "Пост 2" });
  const slot = { workplaceId, bookingStart: "2026-12-01T10:00", bookingEnd: "2026-12-01T11:00" };
  const order = await createOrder(companyId, data, slot);
  const completed = await createOrder(companyId, data);
  await prisma.workOrder.update({ where: { id: completed.id }, data: { status: "POSTED" } });
  expect((await findBookableOrders(companyId, clientId, vehicleId)).map((row) => row.id)).toEqual([order.id]);
  expect(await findBookableOrders(companyId, clientId, "another-car")).toEqual([]);
  const appointment = await prisma.appointment.findFirstOrThrow({ where: { orderId: order.id } });
  const second = await bookExistingOrder(companyId, order.id, { ...slot, workplaceId: post.id }, data);
  expect(second.id).not.toBe(appointment.id);
  const previous = { workplaceId: post.id, startAt: second.startAt.toISOString(), endAt: second.endAt.toISOString() };
  const drag = { workplaceId, startAt: "2026-12-01T08:00:00.000Z", endAt: "2026-12-01T09:00:00.000Z", previous };
  await expect(rescheduleAppointment(companyId, second.id, drag, false, true)).rejects.toThrow("Недостаточно прав");
  await expect(rescheduleAppointment(companyId, second.id, { ...previous, previous }, true, true)).rejects.toThrow("уже занято");
  const copy = await rescheduleAppointment(companyId, second.id, drag, true, true);
  expect(copy).toMatchObject({ orderId: order.id, clientId, vehicleId, workplaceId, startAt: new Date(drag.startAt), stage: "NEW" });
  expect(await prisma.appointment.findUnique({ where: { id: second.id } })).toEqual(second);
  expect(await prisma.appointment.findUnique({ where: { id: appointment.id } })).toEqual(appointment);
  expect(await prisma.appointment.count({ where: { orderId: order.id } })).toBe(3);

  const move = { ...drag, startAt: "2026-12-01T09:00:00.000Z", endAt: "2026-12-01T10:30:00.000Z" };
  await rescheduleAppointment(companyId, second.id, move, true);
  expect(await prisma.appointment.findUnique({ where: { id: second.id } })).toMatchObject({
    workplaceId, startAt: new Date(move.startAt), endAt: new Date(move.endAt),
  });
  await expect(rescheduleAppointment(companyId, second.id, move, true)).rejects.toThrow("уже изменилась");
  const otherCar = await addVehicle(companyId, clientId, { make: "Honda", model: "Civic" });
  await expect(updateOrderHeader(companyId, order.id, { ...data, vehicleId: otherCar.id }))
    .rejects.toThrow("Автомобиль сохранённого заказ-наряда изменить нельзя");
  expect(await prisma.appointment.count({ where: { orderId: order.id, vehicleId } })).toBe(3);
  await expect(bookExistingOrder(companyId, completed.id, slot, data)).rejects.toThrow("проведён");
});

it("сохраняет записи из формы вместе с заказом и проверяет рабочий день СТО", async () => {
  const { companyId, clientId, vehicleId, workplaceId } = await fixture();
  await prisma.company.update({ where: { id: companyId }, data: { utcOffset: 420, dayStart: 550, dayEnd: 1210 } });
  const header = { clientId, vehicleId, comment: "До изменения" };
  const slot = { workplaceId, bookingStart: "2026-12-01T09:15", bookingEnd: "2026-12-01T09:30" };
  await expect(createOrder(companyId, header, { ...slot, bookingStart: "2026-12-01T09:00" }, true)).rejects.toThrow("рабочего дня");
  expect(await prisma.workOrder.count({ where: { companyId } })).toBe(0);
  const order = await createOrder(companyId, header, slot, true);
  const existing = await prisma.appointment.findFirstOrThrow({ where: { orderId: order.id } });
  expect(existing.startAt.toISOString()).toBe("2026-12-01T02:15:00.000Z");

  const second = { workplaceId, bookingStart: "2026-12-01T19:45", bookingEnd: "2026-12-01T20:00" };
  for (const [bookingEnd, error] of [
    ["2026-12-01T19:45", "позже начала"],
    ["2026-12-01T19:30", "позже начала"],
    ["2026-12-01T19:50", "кратно 15 минутам"],
    ["2026-12-01T20:15", "рабочего дня"],
  ]) {
    await expect(updateOrderHeader(companyId, order.id, { ...header, comment: "Не сохранится" }, [
      { ...slot, appointmentId: existing.id, bookingEnd: "2026-12-01T10:00" },
      { ...second, bookingEnd },
    ])).rejects.toThrow(error);
  }
  expect(await prisma.workOrder.findUnique({ where: { id: order.id } })).toMatchObject({ comment: "До изменения" });
  expect(await prisma.appointment.findMany({ where: { orderId: order.id } })).toEqual([existing]);

  await updateOrderHeader(companyId, order.id, { ...header, comment: "Сохранено" }, [second]);
  const later = await prisma.appointment.findFirstOrThrow({ where: { orderId: order.id, id: { not: existing.id } } });
  await updateOrderHeader(companyId, order.id, header, [
    { ...second, appointmentId: existing.id }, { ...slot, appointmentId: later.id },
  ]);
  expect(await prisma.appointment.findUnique({ where: { id: existing.id } })).toMatchObject({ startAt: later.startAt });
  expect(await prisma.appointment.findUnique({ where: { id: later.id } })).toMatchObject({ startAt: existing.startAt });

  await prisma.company.update({ where: { id: companyId }, data: { dayEnd: 1440 } });
  await updateOrderHeader(companyId, order.id, header, [{
    workplaceId, bookingStart: "2026-12-01T23:45", bookingEnd: "2026-12-01T24:00",
  }]);
  expect(await prisma.appointment.count({
    where: { orderId: order.id, endAt: new Date("2026-12-01T17:00:00.000Z") },
  })).toBe(1);

  await prisma.company.update({ where: { id: companyId }, data: { dayStart: 600, dayEnd: 1200 } });
  await updateOrderHeader(companyId, order.id, { ...header, comment: "Поменяли рабочие часы" });
  expect(await prisma.appointment.count({ where: { orderId: order.id, stage: { not: "CANCELLED" } } })).toBe(3);
});
