-- 0013 · Tiempos más cortos para la demostración y las pruebas
--
-- Antes: espera entre riegos y reporte del nodo = 300 s por defecto. Con esos valores «Regar ahora» casi siempre cae en la espera
-- (el nodo rechaza la orden) y un nodo caído tarda 15 min en aparecer «sin conexión». Ahora los invernaderos NUEVOS arrancan con
-- 30 s en ambos (un nodo cae a «sin conexión» a los 90 s, y se puede volver a regar a los 30 s).
-- Los invernaderos que siguen con los valores antiguos (300/300) pasan a los nuevos y su versión de umbrales sube en 1, para que el
-- nodo los reciba en su próxima trama. Los que alguien configuró a mano (cualquier otro valor) NO se tocan.

alter table iot.thresholds alter column pump_wait_s set default 30;
alter table iot.thresholds alter column interval_s  set default 30;

update iot.thresholds
   set pump_wait_s = 30, interval_s = 30, version = version + 1, updated_at = now()
 where pump_wait_s = 300 and interval_s = 300;
