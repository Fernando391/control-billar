const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const app = express();
const PORT = process.env.PORT || 10000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Base de datos SQLite
const db = new sqlite3.Database('./billar.db', (err) => {
  if (err) console.error('Error al conectar SQLite:', err.message);
  else console.log('📦 Conectado a la base de datos SQLite');
});

// Inicialización de esquemas
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS cobros (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mesa_id INTEGER,
      mesa_nombre TEXT,
      modalidad TEXT,
      hora_inicio TEXT,
      hora_fin TEXT,
      minutos_cobrados INTEGER,
      monto_tiempo REAL,
      monto_productos REAL,
      total_cobrado REAL,
      fecha_timestamp INTEGER
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS productos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      precio REAL NOT NULL,
      stock INTEGER DEFAULT 0,
      activo INTEGER DEFAULT 1
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS consumos_mesa (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mesa_id INTEGER NOT NULL,
      producto_id INTEGER NOT NULL,
      producto_nombre TEXT NOT NULL,
      precio_unitario REAL NOT NULL,
      cantidad INTEGER NOT NULL,
      total REAL NOT NULL,
      fecha_timestamp INTEGER
    )
  `);

  // Carga inicial de productos si está vacía
  db.get('SELECT COUNT(*) as count FROM productos', (err, row) => {
    if (row && row.count === 0) {
      const stmt = db.prepare('INSERT INTO productos (nombre, precio, stock) VALUES (?, ?, ?)');
      stmt.run('Cerveza Paceña 620ml', 15.0, 24);
      stmt.run('Cerveza Huari 620ml', 18.0, 24);
      stmt.run('Coca Cola 500ml', 7.0, 30);
      stmt.run('Agua Vital 500ml', 5.0, 20);
      stmt.run('Snacks / Papas', 6.0, 15);
      stmt.finalize();
    }
  });
});

let mesas = [
  { id: 1, nombre: 'Mesa 1 (Pool)', estado: 'disponible', tarifaHora: 30, modalidad: 'libre', inicio: null, finProgramado: null, prepagoMonto: 0 },
  { id: 2, nombre: 'Mesa 2 (Pool)', estado: 'disponible', tarifaHora: 30, modalidad: 'libre', inicio: null, finProgramado: null, prepagoMonto: 0 },
  { id: 3, nombre: 'Mesa 3 (Carambola)', estado: 'disponible', tarifaHora: 40, modalidad: 'libre', inicio: null, finProgramado: null, prepagoMonto: 0 },
  { id: 4, nombre: 'Mesa 4 (Pool)', estado: 'disponible', tarifaHora: 30, modalidad: 'libre', inicio: null, finProgramado: null, prepagoMonto: 0 }
];

// --- ENDPOINTS DE MESAS ---

app.get('/api/mesas', (req, res) => {
  db.all('SELECT * FROM consumos_mesa ORDER BY id ASC', (err, consumos) => {
    if (err) return res.status(500).json({ error: err.message });

    const mesasConConsumos = mesas.map(m => {
      const items = (consumos || []).filter(c => c.mesa_id === m.id);
      const totalBar = items.reduce((acc, cur) => acc + cur.total, 0);
      return { ...m, consumos: items, totalBar };
    });

    res.json(mesasConConsumos);
  });
});

app.post('/api/mesas/:id/iniciar', (req, res) => {
  const id = parseInt(req.params.id);
  const { modalidad, minutos, monto } = req.body;
  const mesa = mesas.find(m => m.id === id);

  if (!mesa) return res.status(404).json({ error: 'Mesa no encontrada' });
  if (mesa.estado === 'ocupada') return res.status(400).json({ error: 'Mesa ocupada' });

  const ahora = Date.now();
  mesa.estado = 'ocupada';
  mesa.inicio = ahora;

  db.run('DELETE FROM consumos_mesa WHERE mesa_id = ?', [id]);

  if (modalidad === 'tiempo' && minutos) {
    mesa.modalidad = 'prepago';
    mesa.prepagoMonto = (minutos / 60) * mesa.tarifaHora;
    mesa.finProgramado = ahora + (minutos * 60 * 1000);
  } else if (modalidad === 'monto' && monto) {
    mesa.modalidad = 'prepago';
    mesa.prepagoMonto = parseFloat(monto);
    const minCalculados = (mesa.prepagoMonto / mesa.tarifaHora) * 60;
    mesa.finProgramado = ahora + (minCalculados * 60 * 1000);
  } else {
    mesa.modalidad = 'libre';
    mesa.finProgramado = null;
    mesa.prepagoMonto = 0;
  }

  res.json({ mensaje: `${mesa.nombre} iniciada`, mesa });
});

app.post('/api/mesas/:id/detener', (req, res) => {
  const id = parseInt(req.params.id);
  const mesa = mesas.find(m => m.id === id);

  if (!mesa || mesa.estado === 'disponible') {
    return res.status(400).json({ error: 'La mesa no está activa' });
  }

  const fin = Date.now();
  const duracionMinutos = Math.max(1, Math.round((fin - mesa.inicio) / 60000));
  let totalTiempo = 0;
  let modalidadGuardada = '';

  if (mesa.modalidad === 'prepago') {
    totalTiempo = mesa.prepagoMonto;
    modalidadGuardada = 'PREPAGO';
  } else {
    const minACobrar = Math.max(duracionMinutos, 15);
    totalTiempo = (minACobrar / 60) * mesa.tarifaHora;
    modalidadGuardada = 'LIBRE';
  }

  db.all('SELECT * FROM consumos_mesa WHERE mesa_id = ?', [id], (err, items) => {
    const totalBar = items ? items.reduce((acc, c) => acc + c.total, 0) : 0;
    const granTotal = parseFloat((totalTiempo + totalBar).toFixed(2));

    const inicioStr = new Date(mesa.inicio).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const finStr = new Date(fin).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const query = `
      INSERT INTO cobros (mesa_id, mesa_nombre, modalidad, hora_inicio, hora_fin, minutos_cobrados, monto_tiempo, monto_productos, total_cobrado, fecha_timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    db.run(query, [mesa.id, mesa.nombre, modalidadGuardada, inicioStr, finStr, duracionMinutos, totalTiempo, totalBar, granTotal, fin], function() {
      db.run('DELETE FROM consumos_mesa WHERE mesa_id = ?', [id]);

      mesa.estado = 'disponible';
      mesa.inicio = null;
      mesa.finProgramado = null;
      mesa.prepagoMonto = 0;
      mesa.modalidad = 'libre';

      res.json({
        mensaje: 'Mesa cobrada exitosamente',
        detalle: {
          mesaNombre: mesa.nombre,
          modalidad: modalidadGuardada,
          minutos: duracionMinutos,
          montoTiempo: totalTiempo.toFixed(2),
          montoBar: totalBar.toFixed(2),
          totalPagar: granTotal.toFixed(2)
        }
      });
    });
  });
});

// --- ENDPOINTS DE BAR Y PRODUCTOS ---

app.get('/api/productos', (req, res) => {
  db.all('SELECT * FROM productos WHERE activo = 1 ORDER BY nombre ASC', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows || []);
  });
});

app.post('/api/productos', (req, res) => {
  const { nombre, precio, stock } = req.body;
  if (!nombre || precio === undefined) return res.status(400).json({ error: 'Nombre y precio requeridos' });

  db.run('INSERT INTO productos (nombre, precio, stock) VALUES (?, ?, ?)', 
    [nombre.trim(), parseFloat(precio), parseInt(stock) || 0], 
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ id: this.lastID, nombre, precio, stock: parseInt(stock) || 0 });
    }
  );
});

app.put('/api/productos/:id/stock', (req, res) => {
  const id = parseInt(req.params.id);
  const { stock } = req.body;

  db.run('UPDATE productos SET stock = ? WHERE id = ?', [parseInt(stock), id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ mensaje: 'Stock actualizado' });
  });
});

app.delete('/api/productos/:id', (req, res) => {
  const id = parseInt(req.params.id);
  db.run('UPDATE productos SET activo = 0 WHERE id = ?', [id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ mensaje: 'Producto desactivado' });
  });
});

app.post('/api/mesas/:id/consumo', (req, res) => {
  const mesaId = parseInt(req.params.id);
  const { productoId, cantidad } = req.body;
  const cant = parseInt(cantidad) || 1;

  db.get('SELECT * FROM productos WHERE id = ? AND activo = 1', [productoId], (err, prod) => {
    if (!prod) return res.status(404).json({ error: 'Producto no disponible' });
    if (prod.stock < cant) {
      return res.status(400).json({ error: `Stock insuficiente (Quedan ${prod.stock} unidades)` });
    }

    const total = prod.precio * cant;
    const stmt = `INSERT INTO consumos_mesa (mesa_id, producto_id, producto_nombre, precio_unitario, cantidad, total, fecha_timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)`;
    
    db.run(stmt, [mesaId, prod.id, prod.nombre, prod.precio, cant, total, Date.now()], function(err) {
      if (err) return res.status(500).json({ error: err.message });
      
      db.run('UPDATE productos SET stock = stock - ? WHERE id = ?', [cant, prod.id], () => {
        res.json({ mensaje: 'Consumo cargado y stock descontado' });
      });
    });
  });
});

app.delete('/api/consumos/:id', (req, res) => {
  const consumoId = parseInt(req.params.id);
  
  db.get('SELECT * FROM consumos_mesa WHERE id = ?', [consumoId], (err, consumo) => {
    if (!consumo) return res.status(404).json({ error: 'Consumo no encontrado' });

    db.run('DELETE FROM consumos_mesa WHERE id = ?', [consumoId], (err) => {
      if (err) return res.status(500).json({ error: err.message });

      db.run('UPDATE productos SET stock = stock + ? WHERE id = ?', [consumo.cantidad, consumo.producto_id], () => {
        res.json({ mensaje: 'Consumo cancelado y stock restablecido' });
      });
    });
  });
});

app.post('/api/bar/venta-directa', (req, res) => {
  const { productoId, cantidad } = req.body;
  const cant = parseInt(cantidad) || 1;

  db.get('SELECT * FROM productos WHERE id = ? AND activo = 1', [productoId], (err, prod) => {
    if (!prod) return res.status(404).json({ error: 'Producto no disponible' });
    if (prod.stock < cant) {
      return res.status(400).json({ error: `Stock insuficiente (Quedan ${prod.stock} unidades)` });
    }

    const total = parseFloat((prod.precio * cant).toFixed(2));
    const ahora = Date.now();
    const horaStr = new Date(ahora).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const query = `
      INSERT INTO cobros (mesa_id, mesa_nombre, modalidad, hora_inicio, hora_fin, minutos_cobrados, monto_tiempo, monto_productos, total_cobrado, fecha_timestamp)
      VALUES (0, 'Barra / Mostrador', 'BARRA', ?, ?, 0, 0, ?, ?, ?)
    `;

    db.run(query, [horaStr, horaStr, total, total, ahora], function(err) {
      if (err) return res.status(500).json({ error: err.message });

      db.run('UPDATE productos SET stock = stock - ? WHERE id = ?', [cant, prod.id], () => {
        res.json({
          mensaje: 'Venta de mostrador realizada',
          detalle: {
            producto: prod.nombre,
            cantidad: cant,
            total: total.toFixed(2)
          }
        });
      });
    });
  });
});

// HISTORIAL COMPATIBLE 100% CON REGISTROS VIEJOS Y NUEVOS
app.get('/api/historial', (req, res) => {
  db.all('SELECT * FROM cobros ORDER BY id DESC LIMIT 50', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });

    const safeRows = (rows || []).map(r => {
      const mesaNombre = r.mesa_nombre || r.mesaNombre || r.mesa || (`Mesa ${r.mesa_id || ''}`);
      const modalidad = (r.modalidad || 'LIBRE').toUpperCase();
      const horaInicio = r.hora_inicio || r.horaInicio || r.inicio || '-';
      const horaFin = r.hora_fin || r.horaFin || r.fin || '-';
      const minutosCobrados = r.minutos_cobrados ?? r.minutosCobrados ?? r.minutos ?? r.duracion ?? 0;
      
      const totalCobrado = Number(r.total_cobrado ?? r.totalCobrado ?? r.total ?? r.monto ?? 0);
      const montoBar = Number(r.monto_productos ?? r.montoProductos ?? r.monto_bar ?? 0);
      const montoTiempo = Number(r.monto_tiempo ?? r.montoTiempo ?? (totalCobrado - montoBar));

      return {
        id: r.id,
        mesaNombre,
        modalidad,
        horaInicio,
        horaFin,
        minutosCobrados,
        montoTiempo,
        montoBar,
        totalCobrado
      };
    });

    const totalRecaudado = safeRows.reduce((acc, cur) => acc + cur.totalCobrado, 0);
    const totalTiempo = safeRows.reduce((acc, cur) => acc + cur.montoTiempo, 0);
    const totalBar = safeRows.reduce((acc, cur) => acc + cur.montoBar, 0);

    res.json({
      historial: safeRows,
      totalRecaudado,
      totalTiempo,
      totalBar
    });
  });
});

// Endpoint para limpiar cobros de prueba si lo deseas
app.post('/api/historial/limpiar', (req, res) => {
  db.run('DELETE FROM cobros', () => {
    res.json({ mensaje: 'Historial reiniciado' });
  });
});

app.listen(PORT, () => {
  console.log(`🎱 Servidor corriendo en el puerto ${PORT}`);
});