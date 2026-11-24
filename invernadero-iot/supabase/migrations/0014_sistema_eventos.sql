-- 0014 · Registro de eventos de TODOS los sistemas (para la página «Sistema» del dashboard)
--
-- Cada parte de la cadena (puente USB del PC, pasarela, malla de radio, envío a AWS, copia a Supabase) escribe aquí sus eventos
-- con el mismo código fijo que ya imprime en su consola (NODO_CONECTADO, TRAMA_RX, UPLINK_ENVIADO…). Además la pasarela guarda,
-- por cada trama cifrada que recibe, los PASOS del cifrado (tamaños, nonce, etiqueta, clave envuelta…): NUNCA claves ni tokens.
-- Es un registro «de consulta», no una bitácora de auditoría: se recorta solo (≈5 000 filas), así no llena la SD de la Pi.
-- (No se copia a Supabase: vale solo para ESTA Pi.)

create table if not exists iot.system_events (
  id       bigserial primary key,
  ts       timestamptz not null default now(),
  source   text not null check (source in ('puente', 'pasarela', 'cifrado', 'malla', 'uplink', 'sync', 'sistema')),
  level    text not null default 'info' check (level in ('info', 'aviso', 'error')),
  code     text not null,
  node     text,                                   -- 'nodo-8d572e' cuando el evento es de un nodo
  message  text not null,
  detail   jsonb
);

create index if not exists system_events_source_idx on iot.system_events (source, id desc);
create index if not exists system_events_node_idx   on iot.system_events (node, id desc) where node is not null;
create index if not exists system_events_code_idx   on iot.system_events (code, id desc);

alter table iot.system_events enable row level security;
revoke all on iot.system_events from public, anon, authenticated;
drop policy if exists app_all on iot.system_events;
create policy app_all on iot.system_events for all to iot_app using (true) with check (true);

grant select, insert, delete on iot.system_events to iot_app;
grant usage, select on sequence iot.system_events_id_seq to iot_app;

comment on table iot.system_events is 'Eventos de los distintos sistemas (puente, pasarela, cifrado, uplink, sync) para la página Sistema. Se recorta solo.';
