var result = 0;
var finally_ran = 0;

{
    try {
        result = 1;
    } finally {
        finally_ran = 1;
    }
}

1;
1;