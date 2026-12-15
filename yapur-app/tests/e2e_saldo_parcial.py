# Mensualidad cobrada en parte (pagó $17.000 de un mes de $18.000): el recibo, el aviso del cobro y la ficha dicen que queda un saldo.
import asyncio, sys, os
sys.path.insert(0, os.path.dirname(__file__))
src = open(os.path.join(os.path.dirname(__file__), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)

SEED = """async () => {
  const cur = curMonth(), mk = (id, nombre, o) => putItem('clientes', clientShard(id), id, Object.assign({nombre, estado: 'activo', desde: cur, ciclo: 1, alta: todayStr(), tel: '', dir: '', creado: Date.now(), mod: Date.now()}, o));
  await S.db.collection('planes').doc('p1').set({nombre: 'Hogar 150', bajada: 15, subida: 15, precio: 18000, tecnologia: 'ambas', activo: true, mod: Date.now()});
  await mk('i', 'Ibalo Ricardo', {planId: 'p1', ciclo: 2, dni: '33696670', dir: 'Circunvalación Ruta 92', loc: 'Añatuya'});
  await mk('h', 'Empresa Madre', {planId: 'p1', dni: '30-71234567-8', dir: 'Belgrano 100'});
  await mk('m', 'Sucursal Norte', {planId: 'p1', cuenta: 'h', dir: 'Norte 5'});
}"""

async def cobrar(pg, cid, monto):
    await pg.evaluate("(i)=>openCobro(i)", cid); await pg.wait_for_selector('#cb-monto')
    if monto is not None: await pg.fill('#cb-monto', str(monto))
    await pg.wait_for_timeout(200)

async def main():
    api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'})
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.evaluate(SEED)
        await pg.wait_for_function("S.clientes.size >= 3 && S.planes.has('p1')", timeout=10000)
        mes = await pg.evaluate("monthLabel(todayStr().slice(0,7))")

        # 1) cobra 17.000 de 18.000: avisa antes de registrar
        await cobrar(pg, 'i', None)
        check('el monto viene completo (18.000)', (await pg.input_value('#cb-monto')) == '18000', await pg.input_value('#cb-monto'))
        await pg.fill('#cb-monto', '17000'); await pg.wait_for_timeout(200)
        h = await pg.inner_text('#cb-sum')
        check('antes de registrar avisa que es un pago parcial y cuánto falta', 'Pago parcial' in h and '1.000' in h, h)
        await pg.click('#cb-go')
        await pg.wait_for_selector('.rc', timeout=8000)
        rec = await pg.evaluate("[...S.pagos.values()].find(x=>x.c==='i').recibo")
        sd = await pg.inner_text('[data-saldo]')
        check('debajo del recibo dice cuánto queda: saldo pendiente $1.000, precio del mes y lo pagado', 'Saldo pendiente' in sd and '1.000' in sd and '18.000' in sd and '17.000' in sd, sd)
        dentro = await pg.evaluate("()=>!!document.querySelector('.rc [data-saldo], .rc .sd')")
        check('el recibo en sí queda igual: el saldo no está dentro', not dentro)
        tt = await pg.evaluate("[...document.querySelectorAll('.toast')].map(t=>t.textContent).join(' | ')")
        check('al registrar el cobro avisa que queda un saldo', 'Queda un saldo' in tt and '1.000' in tt, tt)
        rt = await pg.evaluate("(r)=>receiptText(r)", rec)
        check('el recibo en texto sigue sin saldo adentro', 'saldo' not in rt.lower(), rt[-200:])
        wa = await pg.evaluate("(r)=>[saldoNota(receiptData(r)),saldoCorto(receiptData(r))]", rec)
        href = await pg.evaluate("()=>{const a=document.querySelector('#rc-wa');return a&&a.href?decodeURIComponent(a.href):''}")
        wa = [t.replace('\xa0', ' ') for t in wa]; href = href.replace('\xa0', ' ')
        check('el texto y el epígrafe de WhatsApp llevan el saldo aparte', 'Saldo pendiente: $ 1.000' in wa[0] and wa[1] == 'Saldo pendiente de diciembre: $ 1.000' and (not href or 'Saldo pendiente: $ 1.000' in href), [wa, href[-120:]])
        alto = await pg.evaluate("(r)=>{const d=receiptData(r),a=receiptCanvas(d).height;d.saldos=[];return [a,receiptCanvas(d).height]}", rec)
        check('el recibo como imagen (WhatsApp) queda igual, sin el saldo', alto[0] == alto[1], alto)
        if os.environ.get('VIS_OUT'):
            await pg.evaluate("document.querySelector('[data-saldo]').scrollIntoView({block:'center'})"); await pg.wait_for_timeout(5500)
            await pg.screenshot(path=os.path.join(os.environ['VIS_OUT'], 'saldo_recibo.png'))
        await pg.evaluate("closeModal()")

        # 2) la ficha y las listas lo muestran mientras el mes no se completa
        r = await pg.evaluate("(()=>{const c=S.clientes.get('i');return {chip:billChip(c),cl:cutLine(c)}})()")
        check('el chip del cliente dice cuánto falta (no «Mes a vencer»)', 'Falta' in r['chip'] and '1.000' in r['chip'] and 'Mes a vencer' not in r['chip'], r['chip'])
        check('el aviso de la ficha cuenta lo que pagó y lo que falta', r['cl'] and 'pagó' in r['cl']['txt'] and '1.000' in r['cl']['txt'], r['cl'])
        if os.environ.get('VIS_OUT'):
            await pg.evaluate("openClient('i')"); await pg.wait_for_timeout(900)
            await pg.screenshot(path=os.path.join(os.environ['VIS_OUT'], 'saldo_ficha.png')); await pg.evaluate("closeModal()")

        # 3) paga lo que falta: el recibo nuevo ya no lleva saldo; el anterior sigue diciendo lo que quedaba en ese momento
        await cobrar(pg, 'i', None)
        check('el cobro siguiente propone solo lo que falta (1.000)', (await pg.input_value('#cb-monto')) == '1000', await pg.input_value('#cb-monto'))
        await pg.click('#cb-go'); await pg.wait_for_selector('.rc', timeout=8000)
        check('el recibo que completa el mes no lleva saldo', await pg.locator('[data-saldo]').count() == 0)
        await pg.evaluate("closeModal()")
        s2 = await pg.evaluate("(r)=>receiptData(r).saldos.map(x=>x.falta)", rec)
        check('el recibo anterior conserva el saldo que había en ese momento', s2 == [1000], s2)
        chip = await pg.evaluate("billChip(S.clientes.get('i'))")
        check('con el mes completo vuelve a «Al día»', 'Al día' in chip and 'Falta' not in chip, chip)

        # 4) un recibo anulado no lleva saldo
        ok = await pg.evaluate("""(()=>{const ps=[...S.pagos.values()].filter(x=>x.recibo===%s);const a=ps.map(x=>Object.assign({},x,{anulado:true}));return a.length})()""" % repr(rec))
        sin = await pg.evaluate("""(r)=>{const ps=paymentsOfReceipt(r).map(x=>Object.assign({},x,{anulado:true}));return saldosDeRecibo(ps).length}""", rec)
        check('un recibo anulado no lleva saldo', sin == 0, sin)

        # 5) cuenta unificada: 30.000 de 36.000 → el saldo es del servicio que quedó corto, con su nombre
        await cobrar(pg, 'h', None)
        check('la cuenta propone el total de los dos servicios (36.000)', (await pg.input_value('#cb-monto')) == '36000', await pg.input_value('#cb-monto'))
        await pg.fill('#cb-monto', '30000'); await pg.click('#cb-go'); await pg.wait_for_selector('.rc', timeout=8000)
        n = await pg.locator('[data-saldo]').count(); t = await pg.inner_text('[data-saldo]') if n else ''
        check('en una cuenta el saldo dice de qué servicio es', n == 1 and 'Sucursal Norte' in t and '6.000' in t, t)
        await pg.evaluate("closeModal()")
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
