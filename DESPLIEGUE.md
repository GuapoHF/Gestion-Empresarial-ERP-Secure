# Cómo publicar, instalar y actualizar Gestión Empresarial

El sistema tiene dos partes:

- **Base de datos** en Supabase (en internet). Ahí viven todos los datos.
- **Aplicación** (Node.js). Sirve las pantallas y se conecta a la base de datos.

Como lo van a usar personas en otro país, la opción recomendada es la **A: publicarlo como página web**.
Todos entran con un enlace (`https://...`) desde cualquier computadora o celular, sin instalar nada,
y cuando subes una actualización les llega a todos al mismo tiempo.

| | A. Página web (recomendada) | B. Instalado en una PC |
|---|---|---|
| Quién puede entrar | Cualquiera con el enlace y su usuario | Solo quien esté en esa PC (o en su misma red) |
| Instalar en cada equipo | No | Sí (Node.js + archivos) |
| Actualizaciones | Automáticas al subir a GitHub | Hay que copiar los archivos nuevos en cada PC |
| Costo aproximado | Render Starter ~7 USD/mes + Supabase (gratis o Pro ~25 USD/mes) | Solo Supabase |

> Revisa los precios actuales en render.com/pricing y supabase.com/pricing; pueden cambiar.

---

## 1. Preparar la base de datos (Supabase) — se hace una sola vez

1. Entra a <https://supabase.com/dashboard> y crea un proyecto (**New project**).
   Elige la región **East US (North Virginia)**, que es la más cercana a Honduras y México.
2. Guarda la contraseña de la base de datos en un lugar seguro.
3. Abre **SQL Editor → New query**, pega **todo** el archivo `SRC/Backend/database/schema.sql` y pulsa **Run**.
   Se puede volver a ejecutar sin problema (no borra datos); hazlo también después de cada actualización grande.
4. Ve a **Connect** (botón arriba) → **Session pooler** y copia la cadena. Se ve así:

   ```
   postgresql://postgres.ABCDEFGHIJ:[YOUR-PASSWORD]@aws-0-us-east-1.pooler.supabase.com:5432/postgres
   ```

   Cambia `[YOUR-PASSWORD]` por tu contraseña. Si la contraseña tiene `@ : / # %`, conviértela primero con:

   ```bash
   node -p "encodeURIComponent('TU CONTRASEÑA')"
   ```

   Usa el **Session pooler** (no la conexión directa): Render y la mayoría de redes solo tienen IPv4.

---

## 2. Opción A — Publicarlo como página web (Render)

### 2.1 Primera publicación

1. Crea una cuenta en <https://render.com> e inicia sesión con tu cuenta de GitHub.
2. Pulsa **New → Blueprint** y elige el repositorio `Gestion-Empresarial-ERP-Secure`.
   Render lee el archivo `render.yaml` y prepara todo solo.
3. Te pedirá los valores que faltan:
   - `SUPABASE_DB_URL`: la cadena del paso 1.4.
   - `APP_ORIGIN`: déjalo vacío por ahora (lo llenas en el paso 6).
   - `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_USERNAME`, `BOOTSTRAP_ADMIN_PASSWORD`: los datos del primer
     administrador. La contraseña debe tener de 12 a 72 caracteres, con letras y números.
4. Pulsa **Apply**. En unos minutos verás **Live** y una dirección como
   `https://gestion-empresarial.onrender.com`.
5. Abre esa dirección e inicia sesión con el administrador.
6. En Render → tu servicio → **Environment**:
   - Pon en `APP_ORIGIN` la dirección final (ej. `https://gestion-empresarial.onrender.com`).
   - **Borra** las tres variables `BOOTSTRAP_ADMIN_*` (ya no se necesitan).
   - Guarda; Render reinicia solo.

> ⚠️ `DATA_ENCRYPTION_KEY`, `DATA_HMAC_KEY` y `PASSWORD_PEPPER` las genera Render una vez.
> **Nunca las cambies ni las borres**: si cambian, los datos cifrados y las contraseñas dejan de funcionar.
> Cópialas a un gestor de contraseñas como respaldo.

### 2.2 Dar acceso a los usuarios

Comparte el enlace. Cada persona entra a **Regístrate aquí**, elige su empresa y área, y el administrador
la aprueba en **Administrador → Autorización de cuentas**. Los permisos finos se ajustan en
**Administrador → Roles y Privilegios** (ahí también están las nuevas secciones *Comparativo* y *Notas de Venta*).

### 2.3 Dominio propio (opcional)

En Render → **Settings → Custom Domains** agrega, por ejemplo, `erp.tuempresa.com` y crea el registro DNS
que te indica. Render pone el certificado HTTPS automáticamente. Después actualiza `APP_ORIGIN`.

### 2.4 Cómo llegan las actualizaciones

Cada vez que se sube un cambio a la rama principal (`main`) del repositorio en GitHub, Render lo publica
solo en 2–3 minutos, sin borrar datos (los datos viven en Supabase, no en Render).

1. Haz los cambios en una rama y abre un Pull Request.
2. Prueba en tu PC (Opción B) o revisa los cambios.
3. Haz *merge* a `main` → Render publica la nueva versión.
4. Si la versión trae tablas nuevas, vuelve a ejecutar `schema.sql` en Supabase (el servidor también las
   crea solo al arrancar).
5. Verifica la versión publicada en `https://TU-DIRECCION/api/health` (campo `version`).

Si algo sale mal: Render → **Events** → elige la versión anterior → **Rollback**.

### 2.5 Respaldos

Supabase hace respaldos diarios en los planes de pago (**Database → Backups**). En el plan gratuito,
descarga un respaldo manual periódicamente y ten en cuenta que los proyectos gratuitos se pausan tras
una semana sin uso; para uso diario de un negocio conviene el plan Pro.

---

## 3. Opción B — Instalarlo en una PC (descargar y ejecutar)

Sirve para probar, para una demostración o para una sola sucursal.

1. Instala **Node.js LTS** desde <https://nodejs.org> (siguiente, siguiente, finalizar).
2. Descarga el sistema: en GitHub → botón verde **Code → Download ZIP**, y descomprímelo
   (o `git clone` si usas Git).
3. **Windows:** doble clic en `INICIAR-WINDOWS.bat`.
   **Mac/Linux:** en una terminal, `./iniciar.sh`.
4. La primera vez se abre el archivo `SRC/Backend/.env` en el Bloc de notas. Cambia estas líneas:

   ```dotenv
   SUPABASE_DB_URL=postgresql://postgres.ABCDEFGHIJ:CONTRASEÑA@aws-0-us-east-1.pooler.supabase.com:5432/postgres
   DATA_ENCRYPTION_KEY=   (genera una con el comando de abajo)
   PASSWORD_PEPPER=       (una frase secreta larga)
   BOOTSTRAP_ADMIN_PASSWORD=UnaClaveSegura2026
   ```

   Para generar la clave de cifrado:

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

   Si la PC y el servidor web van a usar **la misma base de datos**, usa exactamente los mismos
   `DATA_ENCRYPTION_KEY`, `DATA_HMAC_KEY` y `PASSWORD_PEPPER` que en Render.

   Para **probar sin internet** (datos de prueba que se borran al cerrar): `SUPABASE_DB_URL=local`.
5. Guarda, vuelve a ejecutar el archivo de inicio y abre <http://localhost:3000>.

Otras computadoras de la misma red pueden entrar con `http://IP-DE-ESA-PC:3000`
(agrega esa dirección a `ALLOWED_ORIGINS` y `APP_ORIGIN` en el `.env`).

Para actualizar una PC: descarga el ZIP nuevo, reemplaza la carpeta **conservando tu archivo
`SRC/Backend/.env`**, y vuelve a ejecutar el archivo de inicio.

---

## 4. Problemas frecuentes

| Mensaje | Solución |
|---|---|
| `Configuracion de seguridad incompleta para produccion` | Falta `SUPABASE_DB_URL`, `DATA_ENCRYPTION_KEY` o `PASSWORD_PEPPER` en Render/`.env`. |
| No conecta a la base de datos / `ENETUNREACH` | Usa la cadena del **Session pooler**, no la conexión directa. |
| `password authentication failed` | Contraseña incorrecta o con caracteres sin codificar (ver paso 1.4). |
| La página tarda ~1 minuto en abrir | Estás en el plan gratuito de Render, que se duerme; usa el plan Starter. |
| Los enlaces de "Olvidé mi contraseña" apuntan a localhost | Configura `APP_ORIGIN` con la dirección pública. |
