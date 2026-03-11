        // Billing toggle
        const monthlyPrices = {
            starter: 49,
            pro: 249,
            scale: 999
        };

        const annualPrices = {
            starter: 39,
            pro: 199,
            scale: 799
        };

        let isAnnual = false;

        // Event binding for migrated inline handler
        document.addEventListener('DOMContentLoaded', function() {
            var billingToggle = document.getElementById('billingToggle');
            if (billingToggle) billingToggle.addEventListener('click', toggleBilling);
        });

        function toggleBilling() {
            isAnnual = !isAnnual;
            const toggle = document.getElementById('billingToggle');
            const monthlyLabel = document.getElementById('monthlyLabel');
            const annualLabel = document.getElementById('annualLabel');
            const priceAmounts = document.querySelectorAll('.monthly-price');

            if (isAnnual) {
                toggle.classList.add('annual');
                monthlyLabel.classList.remove('active');
                annualLabel.classList.add('active');
                priceAmounts[0].textContent = annualPrices.starter;
                priceAmounts[1].textContent = annualPrices.pro;
                priceAmounts[2].textContent = annualPrices.scale;
            } else {
                toggle.classList.remove('annual');
                monthlyLabel.classList.add('active');
                annualLabel.classList.remove('active');
                priceAmounts[0].textContent = monthlyPrices.starter;
                priceAmounts[1].textContent = monthlyPrices.pro;
                priceAmounts[2].textContent = monthlyPrices.scale;
            }
        }
