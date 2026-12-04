// Kichik interaktivlik (CSP: inline skript yo'q)
(function () {
  // Mobil menyu
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('.menu-btn');
    if (btn) document.querySelector('.top').classList.toggle('open');
  });

  // data-confirm — tasdiqlash oynasi
  document.addEventListener('submit', function (e) {
    var f = e.target;
    var msg = f.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) { e.preventDefault(); return; }
    // Ikki marta yuborishdan himoya (FR-NAV-06)
    if (f.hasAttribute('data-once')) {
      if (f.dataset.sent) { e.preventDefault(); return; }
      f.dataset.sent = '1';
      f.querySelectorAll('button[type=submit]').forEach(function (b) { b.disabled = true; });
    }
  });

  // Rolga qarab maydonlarni ko'rsatish (foydalanuvchi formasi)
  function syncRole() {
    var sel = document.querySelector('select[name=role]');
    if (!sel) return;
    document.querySelectorAll('[data-for]').forEach(function (el) {
      var on = el.getAttribute('data-for').split(' ').indexOf(sel.value) !== -1;
      el.hidden = !on;
      el.querySelectorAll('input, select, textarea').forEach(function (i) { i.disabled = !on; });
    });
  }
  document.addEventListener('change', function (e) {
    if (e.target.matches('select[name=role]')) syncRole();
    if (e.target.closest('[data-capacity]')) capacity();
  });
  document.addEventListener('input', function (e) {
    if (e.target.closest('[data-capacity]')) capacity();
  });

  // Qabul vaqti formasi: rejim va sig'im hisoblagichi (FR-QV-03)
  function toMin(v) { var p = String(v || '').split(':'); return p.length === 2 ? (+p[0]) * 60 + (+p[1]) : NaN; }
  function capacity() {
    var f = document.querySelector('[data-capacity]');
    if (!f) return;
    var jonli = f.querySelector('input[name=rejim][value=jonli]').checked;
    var slotField = f.querySelector('[data-slot-field]');
    slotField.hidden = jonli;
    slotField.querySelector('input').disabled = jonli;
    var s = toMin(f.querySelector('[name=start_time]').value);
    var t = toMin(f.querySelector('[name=end_time]').value);
    var slot = +f.querySelector('[name=slot_min]').value;
    var max = +f.querySelector('[name=max_navbat]').value;
    var out = f.querySelector('[data-capacity-out]');
    if (isNaN(s) || isNaN(t) || t <= s || !max) { out.textContent = '—'; return; }
    if (jonli) { out.textContent = max + ' ta navbat (vaqtsiz, tartib raqami bilan)'; return; }
    if (!slot) { out.textContent = '—'; return; }
    var fit = Math.floor((t - s) / slot);
    out.textContent = Math.min(max, fit) + ' ta navbat (oraliqqa sig\'adi: ' + fit + ')';
  }

  // htmx: server yuborgan toast xabari
  document.body.addEventListener('toast', function (e) { showToast(e.detail.value); });
  document.body.addEventListener('htmx:responseError', function (e) {
    var t = e.detail.xhr && e.detail.xhr.getResponseHeader('HX-Trigger');
    if (!t) showToast('Xatolik yuz berdi');
  });
  function showToast(text) {
    var el = document.getElementById('toast');
    if (!el || !text) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, 3500);
  }
  syncRole();
  capacity();

  // E'lon yaratish: guruhdan yoki ro'yxatdan talabalarni tanlab qo'shish
  var picker = document.querySelector('[data-student-picker]');
  if (picker) {
    var guruhSel = picker.querySelector('[data-picker-guruh]');
    var stuSel = picker.querySelector('[data-picker-student]');
    var groupBox = picker.querySelector('[data-picker-group-box]');
    var groupList = picker.querySelector('[data-picker-group-list]');
    var addAllBtn = picker.querySelector('[data-picker-add-all]');
    var selectedBox = picker.querySelector('[data-picker-selected]');
    var countEl = picker.querySelector('[data-picker-count]');
    var selected = {};

    function allStudentOpts() {
      return Array.prototype.slice.call(stuSel.options).filter(function (o) { return o.value; });
    }

    function renderSelected() {
      var keys = Object.keys(selected);
      countEl.textContent = keys.length + ' ta';
      selectedBox.innerHTML = '';
      if (!keys.length) {
        var empty = document.createElement('span');
        empty.className = 'muted';
        empty.textContent = 'Hali talaba tanlanmagan';
        selectedBox.appendChild(empty);
        return;
      }
      keys.forEach(function (id) {
        var chip = document.createElement('span');
        chip.className = 'pick-chip';
        chip.textContent = selected[id] + ' ';
        var rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'pick-rm';
        rm.setAttribute('aria-label', 'Olib tashlash');
        rm.textContent = '×';
        rm.addEventListener('click', function () {
          delete selected[id];
          renderSelected();
          renderGroupList();
        });
        var inp = document.createElement('input');
        inp.type = 'hidden';
        inp.name = 'student_ids';
        inp.value = id;
        chip.appendChild(rm);
        chip.appendChild(inp);
        selectedBox.appendChild(chip);
      });
    }

    function addStudent(id, label) {
      if (!id) return;
      selected[String(id)] = label;
      renderSelected();
      renderGroupList();
    }

    function renderGroupList() {
      var g = guruhSel.value;
      groupList.innerHTML = '';
      if (!g) {
        var hint = document.createElement('span');
        hint.className = 'muted';
        hint.textContent = 'Yuqoridan guruhni tanlang — talabalar ro\'yxati shu yerda chiqadi';
        groupList.appendChild(hint);
        if (addAllBtn) addAllBtn.hidden = true;
        return;
      }
      groupBox.hidden = false;
      var matches = allStudentOpts().filter(function (o) { return o.getAttribute('data-guruh') === g; });
      if (!matches.length) {
        var p = document.createElement('span');
        p.className = 'muted';
        p.textContent = g + ' guruhida faol talabalar topilmadi';
        groupList.appendChild(p);
        if (addAllBtn) addAllBtn.hidden = true;
        return;
      }
      if (addAllBtn) addAllBtn.hidden = false;
      matches.forEach(function (o) {
        var id = o.value;
        var label = o.textContent;
        var isAdded = Boolean(selected[id]);
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = isAdded ? 'btn-sm pick-added' : 'btn-sm';
        btn.textContent = (isAdded ? '✓ ' : '+ ') + label;
        btn.addEventListener('click', function () {
          if (selected[id]) delete selected[id];
          else selected[id] = label;
          renderSelected();
          renderGroupList();
        });
        groupList.appendChild(btn);
      });
    }

    stuSel.addEventListener('change', function () {
      var opt = stuSel.options[stuSel.selectedIndex];
      if (opt && opt.value) {
        addStudent(opt.value, opt.textContent);
        stuSel.value = '';
      }
    });

    guruhSel.addEventListener('change', renderGroupList);

    if (addAllBtn) {
      addAllBtn.addEventListener('click', function () {
        var g = guruhSel.value;
        allStudentOpts().forEach(function (o) {
          if (o.getAttribute('data-guruh') === g) selected[o.value] = o.textContent;
        });
        renderSelected();
        renderGroupList();
      });
    }

    var form = picker.closest('form');
    if (form) {
      form.addEventListener('submit', function (e) {
        if (!Object.keys(selected).length) {
          e.preventDefault();
          e.stopImmediatePropagation();
          showToast('Kamida bitta talaba tanlang');
        }
      }, true);
    }

    renderSelected();
  }
})();
