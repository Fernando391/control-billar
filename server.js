const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const db = new Database(path.join(__dirname, 'billar.db'));

// Crear tablas base si no existen
db.exec(`
  CREATE TABLE IF NOT EXISTS mesas (
    id INTEGER PRIMARY KEY,
    nombre TEXT NOT NULL,
    tarifaHora REAL NOT NULL,
    estado TEXT DEFAULT 'disponible',
    inicio INTEGER DEFAULT NULL
  );

  CREATE TABLE IF NOT EXISTS cobros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mesaId INTEGER,
    mesaNombre TEXT,
    horaInicio TEXT,
    horaFin TEXT,
    minutosCobrados INTEGER,
    totalCobrado REAL,
    fechaCreacion DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Migración automática: añade columnas faltantes si la base de datos ya existía
function asegurarColumna(tabla, columna, definicion) {
  try {
    db.exec(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicion};`);
  } catch (e) {
    // Si ya existe la columna, no hace nada
  }
}

asegurarColumna('mesas', 'modalidad', "TEXT DEFAULT 'libre'");
asegurarColumna('mesas', 'finProgramado', "INTEGER DEFAULT NULL");
asegurarColumna('mesas', 'prepagoMonto', "REAL DEFAULT 0");
asegurarColumna('cobros', 'modalidad', "TEXT DEFAULT 'LIBRE'");

// Inicializar mesas por defecto si no existen
const countMesas = db.prepare('SELECT count(*) as total FROM mesas').get();
if (countMesas.total === 0) {
  const insertMesa = db.prepare('INSERT INTO mesas (id, nombre, tarifaHora, estado, modalidad, inicio, finProgramado, prepagoMonto) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  insertMesa.run(1, 'Mesa 1 (Pool)', 30, 'disponible', 'libre', null, null, 0);
  insertMesa.run(2, 'Mesa 2 (Pool)', 30, 'disponible', 'libre', null, null, 0);
  insertMesa.run(3, 'Mesa 3 (Carambola)', 40, 'disponible', 'libre', null, null, 0);
  insertMesa.run(4, 'Mesa 4 (Pool)', 30, 'disponible', 'libre', null, null, 0);
}

// 1. Obtener mesas
app.get('/api/mesas', (req, res) => {
  try {
    const mesas = db.prepare('SELECT * FROM mesas ORDER BY id ASC').all();
    res.json(mesas);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Iniciar mesa (Tiempo Libre o Prepago)
app.post('/api/mesas/:id/iniciar', (req, res) => {
  try {
    const mesaId = parseInt(req.params.id);
    const { modalidad, minutos, monto } = req.body;

    const mesa = db.prepare('SELECT * FROM mesas WHERE id = ?').get(mesaId);
    if (!mesa) return res.status(404).json({ error: 'Mesa no encontrada' });
    if (mesa.estado === 'ocupada') return res.status(400).json({ error: 'La mesa ya está ocupada' });

    const ahora = Date.now();
    let finProgramado = null;
    let prepagoMonto = 0;
    let tipoModalidad = 'libre';

    if (modalidad === 'tiempo' && minutos > 0) {
      tipoModalidad = 'prepago';
      finProgramado = ahora + (minutos * 60 * 1000);
      prepagoMonto = Number(((minutos / 60) * mesa.tarifaHora).toFixed(2));
    } else if (modalidad === 'monto' && monto > 0) {
      tipoModalidad = 'prepago';
      prepagoMonto = Number(monto);
      const minutosCalculados = (monto / mesa.tarifaHora) * 60;
      finProgramado = ahora + Math.round(minutosCalculados * 60 * 1000);
    }

    db.prepare(`
      UPDATE mesas 
      SET estado = 'ocupada', modalidad = ?, inicio = ?, finProgramado = ?, prepagoMonto = ? 
      WHERE id = ?
    `).run(tipoModalidad, ahora, finProgramado, prepagoMonto, mesaId);

    res.json({ mensaje: 'Mesa iniciada con éxito' });
  } catch (err) {
    console.error('Error al iniciar mesa:', err);
    res.status(500).json({ error: err.message });
  }
});

// 3. Detener y cobrar mesa
app.post('/api/mesas/:id/detener', (req, res) => {
  try {
    const mesaId = parseInt(req.params.id);
    const mesa = db.prepare('SELECT * FROM mesas WHERE id = ?').get(mesaId);

    if (!mesa || mesa.estado !== 'ocupada' || !mesa.inicio) {
      return res.status(400).json({ error: 'Mesa no válida o inactiva' });
    }

    const fin = Date.now();
    let minutosJugados = Math.ceil((fin - mesa.inicio) / (1000 * 60));
    let totalPagar = 0;

    if (mesa.modalidad === 'prepago') {
      totalPagar = mesa.prepagoMonto;
    } else {
      const minutosCobro = Math.max(minutosJugados, 15); // Mínimo 15 min
      totalPagar = Number(((minutosCobro / 60) * mesa.tarifaHora).toFixed(2));
    }

    const horaInicioStr = new Date(mesa.inicio).toLocaleTimeString();
    const horaFinStr = new Date(fin).toLocaleTimeString();

    db.prepare(`
      INSERT INTO cobros (mesaId, mesaNombre, modalidad, horaInicio, horaFin, minutosCobrados, totalCobrado)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(mesa.id, mesa.nombre, (mesa.modalidad || 'LIBRE').toUpperCase(), horaInicioStr, horaFinStr, minutosJugados, totalPagar);

    db.prepare(`
      UPDATE mesas 
      SET estado = 'disponible', modalidad = 'libre', inicio = NULL, finProgramado = NULL, prepagoMonto = 0 
      WHERE id = ?
    `).run(mesaId);

    res.json({
      mensaje: 'Mesa finalizada',
      detalle: {
        mesaNombre: mesa.nombre,
        modalidad: (mesa.modalidad || 'libre'),
        minutos: minutosJugados,
        totalPagar: totalPagar
      }
    });
  } catch (err) {
    console.error('Error al detener mesa:', err);
    res.status(500).json({ error: err.message });
  }
});

// 4. Historial
app.get('/api/historial', (req, res) => {
  try {
    const historial = db.prepare('SELECT * FROM cobros ORDER BY id DESC LIMIT 20').all();
    const totalRecaudado = db.prepare('SELECT COALESCE(SUM(totalCobrado), 0) as total FROM cobros').get().total;
    res.json({ historial, totalRecaudado: Number(totalRecaudado.toFixed(2)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// En lugar de app.listen(3000, ...)
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🎱 Servidor corriendo en el puerto ${PORT}`);
});