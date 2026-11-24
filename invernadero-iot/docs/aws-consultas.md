# Consultas en AWS (RDS PostgreSQL) — verificar que los datos llegan bien

Se ejecutan en **AWS CloudShell** (la RDS solo acepta conexiones desde la IP de CloudShell; si cambió de sesión, `aws/todo.sh` avisa cómo volver a autorizarla).

## Conectarse

El endpoint y la contraseña de la RDS NO van en este archivo (se versiona en git): están en `dashboard/.demo-credentials.md` (ignorado por git) y los imprime `aws/todo.sh`.

```bash
export PGPASSWORD='<contraseña de la RDS>' PGSSLMODE=require
alias q='psql -h <endpoint de la RDS> -U florasense -d florasense'
q            # sesión interactiva (salir con \q)
q -c "select count(*) from iot_lecturas;"      # una consulta suelta
```

Tablas: `iot_lecturas` (una fila por lectura; clave `(origen, id)`) e `iot_lotes` (bitácora de cada lote que envió la Pi).
Columnas de `iot_lecturas`: `origen, id, ts, invernadero, nodo, temp_c, hum_aire, suelo_raw, suelo_pct, flujo_lmin, bomba, rssi, seq, boot, transporte, via, saltos, recibido_at`.

> `invernadero` = el nombre/grupo del nodo (NOMBRE_NODO del `.ino`). `origen` = qué Pi envió (variable `UPLINK_ORIGEN` de la Pi).

## 1. ¿Está llegando algo? (lo primero que se mira)

```sql
-- Totales y última recepción
select count(*) as lecturas, count(distinct invernadero) as invernaderos, count(distinct origen) as pis,
       max(recibido_at) as ultima_recepcion, now() - max(recibido_at) as hace
  from iot_lecturas;
```

```sql
-- Qué Pi envió, cuánto y desde cuándo
select origen, count(*) as lecturas, min(ts) as primera, max(ts) as ultima, max(recibido_at) as ultima_recepcion
  from iot_lecturas group by origen order by ultima_recepcion desc;
```

## 2. Un renglón por invernadero / grupo

```sql
select invernadero, count(*) as lecturas, max(ts) as ultima_lectura, round(extract(epoch from now() - max(ts))) as seg_desde_la_ultima,
       round(avg(temp_c)::numeric, 1) as temp_media, round(avg(hum_aire)::numeric, 1) as hum_media
  from iot_lecturas group by invernadero order by invernadero;
```

```sql
-- Última lectura de cada invernadero (el «estado actual»)
select distinct on (invernadero) invernadero, ts, temp_c, hum_aire, suelo_raw, suelo_pct, flujo_lmin, bomba, transporte, via, saltos
  from iot_lecturas order by invernadero, ts desc;
```

## 3. Últimas lecturas (ver que son datos reales)

```sql
select origen, invernadero, nodo, ts, temp_c, hum_aire, suelo_raw, flujo_lmin, bomba, saltos, via
  from iot_lecturas order by ts desc limit 20;
```

## 4. La ruta: por dónde llegó cada dato (tramos)

```sql
-- transporte (espnow/http/mqtt), quién lo subió (via) y saltos por radio
select transporte, via, saltos, count(*) as lecturas from iot_lecturas group by 1, 2, 3 order by lecturas desc;
```

```sql
-- Solo lo que vino por la malla ESP-NOW, por nodo
select invernadero, via, round(avg(saltos), 1) as saltos_medios, count(*) as lecturas
  from iot_lecturas where transporte = 'espnow' group by 1, 2 order by 1;
```

## 5. Riego y caudal

```sql
-- Lecturas con la bomba encendida y su caudal
select invernadero, ts, suelo_raw, flujo_lmin from iot_lecturas where bomba order by ts desc limit 20;
```

```sql
-- Resumen de riego por invernadero (cada lectura con bomba ≈ un reporte mientras regaba)
select invernadero, count(*) filter (where bomba) as lecturas_regando, round(max(flujo_lmin)::numeric, 2) as caudal_max_lmin
  from iot_lecturas group by invernadero order by invernadero;
```

## 6. Calidad: huecos, duplicados y retraso

```sql
-- Duplicados: imposibles por la clave (origen, id); debe dar 0 filas
select origen, id, count(*) from iot_lecturas group by 1, 2 having count(*) > 1;
```

```sql
-- Huecos en los ids de cada Pi (0 = no falta ninguna lectura entre la primera y la última)
select origen, max(id) - min(id) + 1 - count(*) as faltantes, count(*) as lecturas from iot_lecturas group by origen;
```

```sql
-- Cuánto tardó en llegar cada lectura a AWS (en operación normal ≈ 5 s; tras un corte de internet, el atraso acumulado)
select origen, round(avg(extract(epoch from recibido_at - ts))::numeric, 1) as seg_medios,
       round(max(extract(epoch from recibido_at - ts))::numeric, 1) as seg_maximo
  from iot_lecturas group by origen;
```

## 7. Frecuencia: ¿llega cada 5 s?

```sql
-- Lotes de los últimos 2 minutos (uno cada ~5 s si todo va bien)
select recibido_at, origen, lecturas from iot_lotes where recibido_at > now() - interval '2 minutes' order by recibido_at desc;
```

```sql
-- Lecturas por minuto, última hora
select date_trunc('minute', recibido_at) as minuto, count(*) as lecturas
  from iot_lecturas where recibido_at > now() - interval '1 hour' group by 1 order by 1 desc limit 15;
```

## 8. Limpiar ANTES DE PRESENTAR (borra datos de AWS; es definitivo)

```sql
-- Empezar la presentación de cero (deja las tablas, vacías)
truncate iot_lecturas, iot_lotes;
```

```sql
-- O solo las pruebas de un origen / de un invernadero
delete from iot_lecturas where origen = 'pc-pruebas';
delete from iot_lecturas where invernadero in ('GRUPO-A', 'GRUPO-B');
```

> Tras vaciar, la Pi sigue enviando solo lo NUEVO (su cursor ya avanzó): no reenvía lo viejo. Si la Pi de la entrega es otra instalación, use un `UPLINK_ORIGEN` propio (p. ej. `pi-entrega`) en su `.env`.

## Si no llega nada: dónde mirar

| Síntoma | Causa probable |
|---|---|
| `lecturas = 0` y la Pi dice «sin red» | La Pi no tiene internet: lo acumula y lo entrega al volver (nada se pierde). |
| `faltantes > 0` | Hubo un corte y aún no se entregó el atraso, o se vació AWS a mano. |
| Hay `iot_lotes` pero no `iot_lecturas` nuevas | Mismo `origen` e ids ya usados: AWS los descarta en silencio. Cambie `UPLINK_ORIGEN` o vacíe las tablas (§8). |
| `psql: timeout` | La IP de CloudShell cambió: vuelva a autorizarla en el grupo de seguridad (aviso de `todo.sh`). |
