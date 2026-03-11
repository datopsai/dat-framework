        document.getElementById('pilotForm').addEventListener('submit', function(e) {
            e.preventDefault();
            const form = this;
            const data = new FormData(form);

            fetch(form.action, {
                method: 'POST',
                body: data,
                headers: { 'Accept': 'application/json' }
            }).then(response => {
                if (response.ok) {
                    window.location.href = 'thank-you.html';
                } else {
                    alert('Oops! Something went wrong. Please try again.');
                }
            }).catch(error => {
                alert('Oops! Something went wrong. Please try again.');
            });
        });
