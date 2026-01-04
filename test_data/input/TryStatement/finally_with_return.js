var finally_ran = 0;

function test() {
    try {
        return 42;
    } finally {
        finally_ran = 1;
    }
}

var result = test();

result;
finally_ran;