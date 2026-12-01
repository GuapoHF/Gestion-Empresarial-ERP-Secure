# Gestion Empresarial — aplicacion de escritorio

Programa para Windows y Mac (Electron) que abre el sistema publicado en internet en su propia ventana.

- No contiene contrasenas ni claves: solo guarda la direccion del servidor.
- Las pantallas vienen del servidor, asi que **cada actualizacion del sistema llega sola** a todas las PCs.
  Solo hay que volver a publicar el instalador si cambia el propio programa (esta carpeta).
- La primera vez pide la direccion del servidor, salvo que el instalador ya la traiga (variable `APP_URL`).
- Recuerda la sesion (hasta 12 horas) y funciona sin internet igual que la version web.

## Publicar los instaladores (sin instalar nada en tu PC)

1. En GitHub: **Settings → Secrets and variables → Actions → Variables → New repository variable**
   `APP_URL` = `https://tu-direccion.onrender.com`
2. **Actions → Instaladores de escritorio → Run workflow**, escribe la version (ej. `1.0.0`) y ejecuta.
3. En ~10 minutos aparece una **Release** con `Gestion-Empresarial-Setup.exe` y `Gestion-Empresarial-Mac.dmg`.
   La pagina `https://tu-direccion/descargar.html` siempre ofrece la version mas reciente.

## Probar o construir localmente

```bash
cd desktop
npm ci
npm start                 # abre el programa
npm run dist:win          # instalador Windows (en Windows, o Linux con Wine)
npm run dist:mac          # .dmg (solo en Mac)
```

## Firma digital (opcional)

Sin certificado de firma, Windows muestra "Windows protegio su PC" (Mas informacion → Ejecutar de todas formas)
y macOS pide abrir la app con clic derecho. Para quitar esos avisos se necesita un certificado de firma de codigo
(Windows) y una cuenta de Apple Developer (Mac).
