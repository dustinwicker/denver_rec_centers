(function () {
  var target = window.__gxpDate;
  if (!target) return;

  function denverDate(unixSeconds) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Denver',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(unixSeconds * 1000));
  }

  function columns() {
    return Array.prototype.slice.call(document.querySelectorAll('.day-column'));
  }

  function columnDates() {
    return columns().map(function (col) {
      return denverDate(Number(col.getAttribute('data-time')));
    });
  }

  function overlayBusy() {
    var overlay = document.querySelector('#overlay-overhaul');
    if (!overlay) return false;
    return window.getComputedStyle(overlay).display !== 'none';
  }

  function waitForSettle(requireBusy) {
    return new Promise(function (resolve) {
      var started = Date.now();
      var sawBusy = false;
      var timer = setInterval(function () {
        if (overlayBusy()) sawBusy = true;
        var ready = columns().length === 7 && !overlayBusy();
        var waitedLongEnough = !requireBusy || sawBusy || Date.now() - started > 1200;
        if (ready && waitedLongEnough) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 10000) {
          clearInterval(timer);
          resolve();
        }
      }, 100);
    });
  }

  async function selectDay() {
    var previous = '';
    for (var step = 0; step < 8; step++) {
      await waitForSettle(step > 0);
      var dates = columnDates();
      if (dates.length < 7) return;
      var key = dates.join('|');
      if (key === previous) return;
      previous = key;
      var match = dates.indexOf(target);
      if (match >= 0) {
        columns()[match].click();
        return;
      }
      var button = document.querySelector(target < dates[0] ? '#prevWeek' : '#nextWeek');
      if (!button) return;
      button.click();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', selectDay);
  } else {
    selectDay();
  }
})();
