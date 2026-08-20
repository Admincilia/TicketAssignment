@echo off
:: Starts the Ticket Assignment API server on port 8700.
:: Run this on the shared server; all Chrome extension users point to it.
::
:: First-time setup:
::   pip install -r requirements.txt
::
:: The server reads the database connection from the same config.ini
:: that the desktop app writes to %APPDATA%\Ticket Assignment\config.ini.
:: Run the desktop app once on this machine first to configure the connection.

cd /d "%~dp0"
uvicorn api:app --host 0.0.0.0 --port 8700
