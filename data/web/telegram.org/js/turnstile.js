var Turnstile = {
  options: {
    url: '',
    requestHash: '',
    managed: false,
    pollInterval: 200,
    deadline: 0
  },
  configure: function(options) {
    Turnstile.options = $.extend({}, Turnstile.options, options || {});
  },
  stateFor: function(owner, control) {
    var $owner = $(owner);
    if (!$owner.length ||
        !$.contains(document, $owner[0]) ||
        $owner.attr('data-dialog-retired') === '1') {
      return false;
    }
    var state = $owner.data('turnstileState');
    if (state) {
      return state;
    }
    var $control = $(control);
    if (!$control.length) {
      return false;
    }
    state = {
      owner: $owner,
      control: $control,
      widget: false,
      widgetId: undefined,
      active: true,
      timer: false,
      deadline: 0,
      resumeStarted: false,
      token: ''
    };
    $owner.data('turnstileState', state);
    return state;
  },
  isActive: function(state) {
    return !!(state &&
      state.active &&
      state.owner &&
      state.owner.length &&
      $.contains(document, state.owner[0]) &&
      state.owner.data('turnstileState') === state &&
      state.owner.attr('data-dialog-retired') !== '1');
  },
  stopTimer: function(state) {
    if (state.timer !== false) {
      clearTimeout(state.timer);
      state.timer = false;
    }
  },
  retire: function(state) {
    if (!state) {
      return;
    }
    state.active = false;
    Turnstile.stopTimer(state);
    state.deadline = 0;
  },
  enableControl: function(state) {
    state.control.prop('disabled', false).removeClass('disabled');
    state.control.find('.radio').prop('disabled', false);
  },
  disableControl: function(state) {
    state.control.prop('disabled', true).addClass('disabled');
    state.control.find('.radio').prop('disabled', true);
  },
  complete: function(state) {
    if (!Turnstile.isActive(state)) {
      return;
    }
    Turnstile.enableControl(state);
    Turnstile.stopTimer(state);
    state.deadline = 0;
    state.active = false;
  },
  resume: function(state) {
    if (!Turnstile.isActive(state) || state.resumeStarted) {
      return false;
    }
    state.resumeStarted = true;
    if (Turnstile.options.managed) {
      return Turnstile.managedSchedule(state, {hash: Turnstile.options.requestHash || ''});
    }
    return Turnstile.schedule(state, {hash: Turnstile.options.requestHash || ''});
  },
  onSuccess: function(state, token) {
    if (!Turnstile.isActive(state) ||
        (state.resumeStarted && state.token === token)) {
      return false;
    }
    Turnstile.stopTimer(state);
    state.resumeStarted = true;
    state.token = token;
    if (Turnstile.options.managed) {
      return Turnstile.managedRequest(state, {token: token, hash: Turnstile.options.requestHash || ''});
    }
    Turnstile.request(state, {token: token, hash: Turnstile.options.requestHash || ''});
    return false;
  },
  schedule: function(state, data) {
    if (!Turnstile.isActive(state)) {
      return false;
    }
    Turnstile.stopTimer(state);
    var token = state.token;
    state.timer = setTimeout(function() {
      state.timer = false;
      if (!Turnstile.isActive(state) || state.token !== token) {
        return;
      }
      Turnstile.request(state, data);
    }, Turnstile.options.pollInterval);
    return false;
  },
  request: function(state, data) {
    if (!Turnstile.isActive(state)) {
      return false;
    }
    Turnstile.stopTimer(state);
    var token = state.token;
    return $.ajax(Turnstile.options.url, {
      type: 'POST',
      data: data,
      dataType: 'json',
      xhrFields: {
        withCredentials: true
      },
      success: function(result) {
        if (!Turnstile.isActive(state) || state.token !== token) {
          return;
        }
        if (result.error) {
          Turnstile.retire(state);
          return showConfirm(result.error, function() {
            location.reload();
          }, 'Reload');
        }
        if (result.pending) {
          return Turnstile.schedule(state, {hash: Turnstile.options.requestHash || ''});
        }
        Turnstile.complete(state);
      },
      error: function() {
        if (!Turnstile.isActive(state) || state.token !== token) {
          return;
        }
        Turnstile.retire(state);
        showConfirm('Captcha verification was interrupted. Reload to continue.', function() {
          location.reload();
        }, 'Reload');
      }
    });
  },
  managedReset: function(state, message) {
    if (!Turnstile.isActive(state)) {
      return false;
    }
    Turnstile.stopTimer(state);
    state.deadline = 0;
    state.resumeStarted = false;
    state.token = '';
    Turnstile.disableControl(state);
    if (state.widget &&
        $.contains(document, state.widget[0]) &&
        typeof state.widgetId !== 'undefined' &&
        typeof turnstile !== 'undefined') {
      turnstile.reset(state.widgetId);
    }
    if (message) {
      showAlert(message);
    }
    return false;
  },
  managedSchedule: function(state, data) {
    if (!Turnstile.isActive(state)) {
      return false;
    }
    Turnstile.stopTimer(state);
    if (state.deadline && Date.now() >= state.deadline) {
      return Turnstile.managedReset(state, 'Captcha verification is taking too long. Please solve it again.');
    }
    var token = state.token;
    state.timer = setTimeout(function() {
      state.timer = false;
      if (!Turnstile.isActive(state) || state.token !== token) {
        return;
      }
      Turnstile.managedRequest(state, data);
    }, Turnstile.options.pollInterval);
    return false;
  },
  managedRequest: function(state, data) {
    if (!Turnstile.isActive(state)) {
      return false;
    }
    Turnstile.stopTimer(state);
    if (!state.deadline) {
      state.deadline = Date.now() + Turnstile.options.deadline;
    }
    if (Date.now() >= state.deadline) {
      return Turnstile.managedReset(state, 'Captcha verification is taking too long. Please solve it again.');
    }
    var token = state.token;
    return $.ajax(Turnstile.options.url, {
      type: 'POST',
      data: data,
      dataType: 'json',
      xhrFields: {
        withCredentials: true
      },
      success: function(result) {
        if (!Turnstile.isActive(state) || state.token !== token) {
          return;
        }
        if (result.error) {
          return Turnstile.managedReset(state, result.error);
        }
        if (result.pending) {
          return Turnstile.managedSchedule(state, {hash: Turnstile.options.requestHash || ''});
        }
        Turnstile.complete(state);
      },
      error: function() {
        if (!Turnstile.isActive(state) || state.token !== token) {
          return;
        }
        Turnstile.stopTimer(state);
        showConfirm('Captcha verification request failed. Please try again.', function() {
          if (!Turnstile.isActive(state) || state.token !== token) {
            return;
          }
          Turnstile.managedRequest(state, data);
        }, 'Retry');
      }
    });
  },
  render: function(root) {
    var $root = $(root || document);
    $root.find('.bt-comment[data-dialog-retired="1"]').each(function() {
      var state = $(this).data('turnstileState');
      if (state) {
        Turnstile.retire(state);
      }
    });
    $root.find('[data-cf-pending-render]').each(function() {
      var el = $(this);
      var $owner = el.closest('.bt-comment');
      var early = !$owner.length;
      if (early) {
        $owner = el.closest('.bt-dialog');
      }
      if (!$owner.length ||
          !$.contains(document, $owner[0]) ||
          $owner.attr('data-dialog-retired') === '1') {
        return;
      }
      var $control = early ? $owner.find('.js-report-start-btn') : $owner.find('.js-cf-controlled');
      var state = Turnstile.stateFor($owner, $control);
      if (!Turnstile.isActive(state)) {
        return;
      }
      state.widget = el;
      if (el.attr('data-cf-resume') === '1') {
        Turnstile.resume(state);
      }
      if (typeof turnstile === 'undefined') {
        return;
      }
      var widget_id = el.data('cf-widget-id');
      if (typeof widget_id !== 'undefined' || el.children().length > 0) {
        el.removeAttr('data-cf-pending-render');
        return;
      }
      widget_id = turnstile.render(this, {
        sitekey: el.attr('data-sitekey'),
        action: el.attr('data-action'),
        cData: el.attr('data-cdata'),
        callback: function(token) {
          Turnstile.onSuccess(state, token);
        },
        theme: el.attr('data-theme') || 'light'
      });
      state.widgetId = widget_id;
      el.data('cf-widget-id', widget_id);
      el.removeAttr('data-cf-pending-render');
    });
  }
};

function onTurnstileReady() {
  $(function() {
    Turnstile.render(document);
  });
}
