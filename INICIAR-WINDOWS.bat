@echo off
chcp 65001 >nul
title Gestion Empresarial
cd /d "%~dp0SRC\Backend"

where node >nul 2>nul
if errorlevel 1 (
  echo No se encontro Node.js. Instala la version LTS desde https://nodejs.org y vuelve a abrir este archivo.
  pause
  exit /b 1
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo Se creo SRC\Backend\.env a partir de la plantilla.
  echo Abrelo con el Bloc de notas, pega tu SUPABASE_DB_URL y vuelve a ejecutar este archivo.
  echo Para probar sin internet escribe:  SUPABASE_DB_URL=local
  notepad ".env"
  pause
  exit /b 0
)

if not exist "node_modules" (
  echo Instalando dependencias por primera vez...
  call npm ci
  if errorlevel 1 (
    echo No se pudieron instalar las dependencias. Revisa tu conexion a internet.
    pause
    exit /b 1
  )
)

echo.
echo Iniciando Gestion Empresarial... abre http://localhost:3000 en el navegador.
echo Para detener el sistema cierra esta ventana.
start "" http://localhost:3000
call npm start
pause
