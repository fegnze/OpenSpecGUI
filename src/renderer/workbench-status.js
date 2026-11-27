(function () {
    'use strict';

    function statusPill(label, tone = 'neutral') {
        const pill = document.createElement('span');
        pill.className = 'wb-status';
        pill.dataset.statusTone = tone;
        pill.textContent = label;
        return pill;
    }

    function setStatusTone(element, tone) {
        element.classList.add('wb-feedback');
        element.dataset.statusTone = tone;
    }

    window.OpenSpecWorkbenchStatus = { statusPill, setStatusTone };
}());
