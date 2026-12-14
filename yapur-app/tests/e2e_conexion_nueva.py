# Instalación en otra dirección de alguien que ya es cliente: la orden arma otra ficha dentro de su misma cuenta unificada (no pisa la conexión que ya anda).
# Chromium real contra workerd.
import asyncio, sys, os
sys.path.insert(0, os.path.dirname(__file__))
src = open(os.path.join(os.path.dirname(__file__), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)

SEED = """async () => {
  const cur = curMonth();
  const mk = (id, nombre, o) => putItem('clientes', clientShard(id), id, Object.assign({nombre, estado: 'activo', desde: cur, ciclo: 1, alta: todayStr(), tel: '', dir: '', creado: Date.now(), mod: Date.now()}, o));
  await mk('a', 'Ruiz Mauro', {dni: '12345678', tel: '3844400697', tec: 'fibra', dir: 'Mza 9 lote 7', loc: '120 viviendas', ip: '10.20.46.18', equipo: 'TPLGBA0BF075', planId: null, precio: 23000});
  await mk('b', 'Ibañez Cristian', {dni: '23456789', tel: '3844673701', tec: 'fibra', dir: 'Wofcy', loc: 'Centro', ip: '10.20.44.91'});
  await mk('h', 'Empresa Madre', {dni: '30-71234567-8', tec: 'fibra', dir: 'Belgrano 100', loc: 'Añatuya', ciclo: 2});
  await mk('m', 'Empresa Madre suc. Norte', {tec: 'fibra', dir: 'Norte 5', cuenta: 'h', ciclo: 2});
  await mk('s', 'Suspendido Sergio', {tec: 'wireless', dir: 'Calle 1', estado: 'suspendido'});
  await mk('n', 'Pendiente Pablo', {estado: 'pendiente', dir: 'Calle 2'});
  await putItem('ordenes', orderShard(todayStr().slice(0,7)), 'ob', {estado: 'pendiente', creado: todayStr(), mod: Date.now(), clientId: 'b', tipo: 'instalacion', fecha: todayStr(), prioridad: 'normal', notas: 'Nueva instalación, 25 de mayo y stemberg'});
}"""

async def main():
    api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'})
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.evaluate(SEED)
        await pg.wait_for_function("S.clientes.size >= 6 && S.ordenes.has('ob')", timeout=10000)
        cl = lambda i: pg.evaluate("(i)=>{const c=S.clientes.get(i);return c?JSON.parse(JSON.stringify(c)):null}", i)
        nord = lambda: pg.evaluate("S.ordenes.size")

        # 1) cliente con conexión: «visita» no pregunta nada; «instalación» sí, y viene marcada
        await pg.evaluate("openOrderForm({clientId:'a'})"); await pg.wait_for_selector('#of-client .geo')
        check('en una visita no se pregunta por la conexión nueva', await pg.locator('#of-nc').count() == 0)
        await pg.select_option('#of-tipo', 'instalacion')
        await pg.wait_for_selector('#of-nc')
        check('en una instalación de alguien con conexión pregunta si es nueva, y viene marcada', await pg.is_checked('#of-nc') and 'Mza 9 lote 7' in await pg.inner_text('#of-conex'))
        # sin la dirección nueva no avanza
        await pg.click('#oform button[type=submit]'); await pg.wait_for_timeout(600)
        check('sin la dirección nueva no crea nada', await nord() == 1 and await pg.locator('#of-nc-dir').count() == 1)
        await pg.fill('#of-nc-dir', '25 de Mayo 100'); await pg.fill('#of-nc-ref', 'frente a la plaza')
        await pg.fill('#of-notas', 'Nueva instalación, 25 de mayo')
        if os.environ.get('VIS_OUT'):
            await pg.evaluate("document.querySelector('#of-conex').scrollIntoView({block:'center'})"); await pg.wait_for_timeout(300)
            await pg.wait_for_timeout(4500); await pg.screenshot(path=os.path.join(os.environ['VIS_OUT'], 'conexion_form.png'))
        await pg.click('#oform button[type=submit]')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=8000)
        await pg.wait_for_function("S.ordenes.size === 2", timeout=8000)
        r = await pg.evaluate("""(()=>{const o=[...S.ordenes.values()].find(x=>x.id!=='ob');const n=S.clientes.get(o.clientId);return {o:o.clientId,t:o.tipo,e:o.estado,n:n&&JSON.parse(JSON.stringify(n)),card:orderCard(o,false)}})()""")
        n = r['n'] or {}
        check('la orden va a una ficha nueva, no a la de siempre', r['o'] != 'a' and r['t'] == 'instalacion' and r['e'] == 'pendiente', r['o'])
        check('la ficha nueva queda por instalar, con la dirección nueva y los datos de la persona', n.get('estado') == 'pendiente' and n.get('dir') == '25 de Mayo 100' and n.get('loc') == '120 viviendas' and n.get('ref') == 'frente a la plaza' and n.get('nombre') == 'Ruiz Mauro' and n.get('tel') == '3844400697' and n.get('dni') == '12345678' and n.get('tec') == 'fibra', n)
        check('queda en la misma cuenta unificada', n.get('cuenta') == 'a' and n.get('ciclo') == 1, [n.get('cuenta'), n.get('ciclo')])
        check('no hereda la IP, la ONU ni el plan de la conexión que ya anda', not n.get('ip') and not n.get('equipo') and not n.get('planId') and not n.get('precio') and not n.get('lat'), n)
        a = await cl('a')
        check('la ficha de siempre no se toca', a['dir'] == 'Mza 9 lote 7' and a['ip'] == '10.20.46.18' and a['equipo'] == 'TPLGBA0BF075' and a['estado'] == 'activo' and not a.get('cuenta') and not a.get('lat'), a)
        check('la tarjeta de la orden le avisa al técnico que es una conexión nueva', 'data-conex' in r['card'] and 'Es una conexión nueva de Ruiz Mauro' in r['card'] and 'Mza 9 lote 7' in r['card'], r['card'][:300])
        if os.environ.get('VIS_OUT'):
            await pg.evaluate("(()=>{const b=document.querySelector('#tabs [data-tab=ordenes]');if(b&&b.getAttribute('aria-selected')!=='true')b.click();})()")
            await pg.wait_for_selector('#or-list', timeout=10000)
            await pg.evaluate("(()=>{const o=[...S.ordenes.values()].find(x=>x.id!=='ob');OR.exp[o.id]=true;OR.scope='todas';OR.estado='abiertas';})()")
            await pg.evaluate("dataChanged('ordenes')"); await pg.wait_for_timeout(800)
            el = pg.locator('[data-conex]').first
            if await el.count(): await el.scroll_into_view_if_needed(); await pg.wait_for_timeout(300)
            await pg.wait_for_timeout(5000); await pg.evaluate("window.scrollBy(0,250)"); await pg.wait_for_timeout(300)
            await pg.screenshot(path=os.path.join(os.environ['VIS_OUT'], 'conexion_orden.png'))
        miembros = await pg.evaluate("cuentaMiembros(S.clientes.get('a')).map(x=>x.dir)")
        check('la cuenta de la persona muestra las dos conexiones', miembros == ['Mza 9 lote 7', '25 de Mayo 100'], miembros)

        # 2) la orden que ya estaba cargada sobre la ficha vieja (Ibañez) se pasa a una conexión nueva editándola
        await pg.evaluate("openOrderForm({id:'ob'})"); await pg.wait_for_selector('#of-nc')
        check('al editar una instalación pendiente también pregunta, y la nota se conserva', await pg.input_value('#of-notas') == 'Nueva instalación, 25 de mayo y stemberg')
        await pg.fill('#of-nc-dir', '25 de Mayo y Stemberg')
        await pg.click('#oform button[type=submit]')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=8000)
        await pg.wait_for_function("S.ordenes.get('ob').clientId !== 'b'", timeout=8000)
        nb = await cl(await pg.evaluate("S.ordenes.get('ob').clientId")); b = await cl('b')
        check('la orden vieja pasó a una ficha nueva dentro de la cuenta de Ibañez', nb['dir'] == '25 de Mayo y Stemberg' and nb['cuenta'] == 'b' and nb['estado'] == 'pendiente' and nb['loc'] == 'Centro', nb)
        check('y la ficha de Ibañez quedó como estaba', b['dir'] == 'Wofcy' and b['ip'] == '10.20.44.91' and not b.get('cuenta'), b)
        await pg.wait_for_timeout(300)
        check('una vez pasada la orden, ya no vuelve a preguntar (la ficha nueva está por instalar)', await pg.evaluate("conexAplica(S.clientes.get(S.ordenes.get('ob').clientId),'instalacion',S.ordenes.get('ob'))") is False)

        # 3) mudanza: sacando la marca se usa la misma ficha
        antes = await pg.evaluate("S.clientes.size")
        await pg.evaluate("openOrderForm({clientId:'s'})"); await pg.wait_for_selector('#of-client .geo')
        await pg.select_option('#of-tipo', 'instalacion'); await pg.wait_for_selector('#of-nc')
        check('un cliente suspendido también tiene conexión: pregunta', True)
        await pg.uncheck('#of-nc')
        check('sacando la marca se esconde la dirección nueva', await pg.is_hidden('#of-nc-dir'))
        await pg.click('#oform button[type=submit]')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=8000)
        await pg.wait_for_function("[...S.ordenes.values()].some(o=>o.clientId==='s')", timeout=8000)
        check('en una mudanza la orden queda en la misma ficha y no se crea otra', await pg.evaluate("S.clientes.size") == antes)

        # 4) cuenta que ya existe: la conexión nueva va a la cuenta principal
        await pg.evaluate("openOrderForm({clientId:'m'})"); await pg.wait_for_selector('#of-client .geo')
        await pg.select_option('#of-tipo', 'instalacion'); await pg.wait_for_selector('#of-nc')
        await pg.fill('#of-nc-dir', 'Sur 77')
        await pg.click('#oform button[type=submit]')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=8000)
        await pg.wait_for_function("[...S.clientes.values()].some(c=>c.dir==='Sur 77')", timeout=8000)
        ns = await pg.evaluate("JSON.parse(JSON.stringify([...S.clientes.values()].find(c=>c.dir==='Sur 77')))")
        check('si ya era sucursal de una cuenta, la nueva va a la cuenta principal y sigue su ciclo', ns['cuenta'] == 'h' and ns['ciclo'] == 2, [ns.get('cuenta'), ns.get('ciclo')])

        # 5) alguien que todavía no es cliente (por instalar) no pregunta nada
        await pg.evaluate("openOrderForm({clientId:'n'})"); await pg.wait_for_selector('#of-client .geo')
        await pg.select_option('#of-tipo', 'instalacion'); await pg.wait_for_timeout(300)
        check('una persona por instalar no pregunta por la conexión nueva', await pg.locator('#of-nc').count() == 0)
        await pg.click('#oform [data-close]')
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
